const api = require("../api/client");
const { pause, confirm, prompt } = require("../utils/input");
const { showStatus } = require("../utils/display");
const { selectModelFromList } = require("../utils/modelSelector");
const { showMenuWithBack } = require("../utils/menuHelper");
const { getEndpoint } = require("../utils/endpoint");
const { getKeyContext, isHashed } = require("../utils/keyScope");
const { requireShared } = require("../utils/requireShared");

const { ACTIVE, BRAND, LEGACY } = requireShared("brand");
// Every provider key / custom-model prefix we have written, active brand first.
const CLIENT_KEYS = [
  ...new Set([ACTIVE.clientConfigKey, BRAND.clientConfigKey, ...LEGACY.clientConfigKeys]),
];
const MODEL_ID_PREFIXES = [
  ...new Set([ACTIVE.customModelIdPrefix, BRAND.customModelIdPrefix, LEGACY.customModelIdPrefix]),
];

const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
};

// Claude model types with defaults (matching Web UI)
const CLAUDE_MODEL_TYPES = [
  {
    id: "sonnet",
    name: "Sonnet",
    envKey: "ANTHROPIC_DEFAULT_SONNET_MODEL",
    defaultValue: "cc/claude-sonnet-4-5-20250929",
  },
  {
    id: "opus",
    name: "Opus",
    envKey: "ANTHROPIC_DEFAULT_OPUS_MODEL",
    defaultValue: "cc/claude-opus-4-5-20251101",
  },
  {
    id: "haiku",
    name: "Haiku",
    envKey: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    defaultValue: "cc/claude-haiku-4-5-20251001",
  },
];

// ─── Shared helpers ───────────────────────────────────────────────────────────

const NO_KEY = "No API key available. Create one in the API Keys menu first.";
const HASHED_NO_KEY = "API key not set: run Quick Setup to add one.";
const FAILED_TO_LOAD = `  ${COLORS.red}Failed to load settings${COLORS.reset}`;
const NOT_CONFIGURED = [
  `Status:   ${COLORS.red}✗ Not configured${COLORS.reset}`,
  `${COLORS.dim}Run "Quick Setup" to configure${COLORS.reset}`,
].join("\n");
const CONFIGURED = `Status:   ${COLORS.green}✓ Configured${COLORS.reset}`;

/** "Label: value" status line, or nothing when the value is empty. */
const line = (label, value, color) => (value ? [`${label}${color}${value}${COLORS.reset}`] : []);

/**
 * A raw API key to write into a tool's config. Legacy storage: the first saved
 * key. Hashed storage never returns a saved key (YAN-3513), so offer to create
 * a personal key for the tool, else take a pasted one.
 * @param {string} toolName - Names the created key
 * @param {{ prompt?: boolean }} [options] - prompt: false never asks (hashed → error)
 * @returns {Promise<{ key: string } | { error: string }>}
 */
async function resolveApiKey(toolName, { prompt: ask = true } = {}) {
  const context = await getKeyContext();
  if (!context.success) return { error: `Failed to fetch key context: ${context.error}` };

  if (!isHashed(context.data)) {
    const result = await api.getApiKeys();
    const keys = result.success ? result.data.keys || [] : [];
    return keys.length > 0 ? { key: keys[0].key } : { error: NO_KEY };
  }

  if (!ask) return { error: HASHED_NO_KEY };
  console.log("\nSaved API keys are stored hashed and cannot be read back.");
  if (context.data.canCreate && (await confirm(`Create a new personal API key for ${toolName}?`))) {
    const created = await api.createApiKey(`${toolName} (Quick Setup)`, {
      workspaceId: context.data.workspaceId,
      type: "user",
    });
    if (created.success && typeof created.data?.key === "string") return { key: created.data.key };
    return { error: `Failed to create key: ${created.error || "no key returned"}` };
  }
  const pasted = ((await prompt("Paste an existing API key (blank to cancel): ")) || "").trim();
  return pasted ? { key: pasted } : { error: NO_KEY };
}

/** Endpoint + API key, or null after telling the user why there is no key. */
async function getEndpointAndKey(port, toolName) {
  const { endpoint } = await getEndpoint(port);
  const resolved = await resolveApiKey(toolName);
  if (resolved.key) return { endpoint, apiKey: resolved.key };
  showStatus(resolved.error, "error");
  await pause();
  return null;
}

async function report(result, successMessage) {
  showStatus(
    result.success ? successMessage : `Failed: ${result.error}`,
    result.success ? "success" : "error",
  );
  await pause();
}

const pickModel = (title, current) => selectModelFromList(title, current, { excludeCombos: true });

// ─── Claude Code ──────────────────────────────────────────────────────────────

/**
 * Build header showing current Claude config status
 * @returns {Promise<string>}
 */
async function buildClaudeHeader() {
  const result = await api.getCliToolSettings("claude");
  if (!result.success) return FAILED_TO_LOAD;

  const env = result.data.settings?.env;
  if (!env?.ANTHROPIC_BASE_URL) return NOT_CONFIGURED;
  return [
    CONFIGURED,
    ...line("Endpoint: ", env.ANTHROPIC_BASE_URL, COLORS.cyan),
    ...line(
      "API Key:  ",
      env.ANTHROPIC_AUTH_TOKEN && `${env.ANTHROPIC_AUTH_TOKEN.substring(0, 10)}...`,
      COLORS.dim,
    ),
  ].join("\n");
}

/**
 * Quick setup for Claude Code — sets endpoint, key, and all default models
 * @param {number} port
 */
async function claudeQuickSetup(port) {
  const target = await getEndpointAndKey(port, "Claude Code");
  if (!target) return;

  const env = {
    ANTHROPIC_BASE_URL: target.endpoint,
    ANTHROPIC_AUTH_TOKEN: target.apiKey,
    API_TIMEOUT_MS: "600000",
  };
  for (const t of CLAUDE_MODEL_TYPES) env[t.envKey] = t.defaultValue;

  await report(await api.applyCliToolSettings("claude", { env }), "Quick Setup completed!");
}

/**
 * Select and save a specific Claude model type
 * @param {Object} modelType
 * @param {string} current
 * @param {number} port
 */
async function claudeSelectModel(modelType, current, port) {
  const selected = await pickModel(`Select ${modelType.name} Model`, current);
  if (!selected) return;

  const env = { [modelType.envKey]: selected };
  let keyNote = "";

  // Also set base URL if not configured yet
  const settingsResult = await api.getCliToolSettings("claude");
  if (!settingsResult.data?.settings?.env?.ANTHROPIC_BASE_URL) {
    const { endpoint } = await getEndpoint(port);
    // Picking a model never creates a key: under hashed storage the token is
    // left for Quick Setup and the user is told so.
    const resolved = await resolveApiKey("Claude Code", { prompt: false });
    env.ANTHROPIC_BASE_URL = endpoint;
    env.API_TIMEOUT_MS = "600000";
    if (resolved.key) env.ANTHROPIC_AUTH_TOKEN = resolved.key;
    else keyNote = ` (${resolved.error})`;
  }

  await report(
    await api.applyCliToolSettings("claude", { env }),
    `${modelType.name} → ${selected} saved!${keyNote}`,
  );
}

/**
 * Claude Code submenu
 * @param {number} port
 * @param {Array<string>} breadcrumb
 */
async function showClaudeCodeMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "🔧 Claude Code Settings",
    breadcrumb,
    headerContent: buildClaudeHeader,
    refresh: async () => {
      const result = await api.getCliToolSettings("claude");
      const env = result.success ? result.data.settings?.env || {} : {};
      return Object.fromEntries(CLAUDE_MODEL_TYPES.map((t) => [t.id, env[t.envKey] || "Not set"]));
    },
    items: [
      { label: "⚡ Quick Setup (recommended)", action: () => claudeQuickSetup(port) },
      ...CLAUDE_MODEL_TYPES.map((t) => ({
        label: (d) => `${t.name} → ${d[t.id]}`,
        action: (d) => claudeSelectModel(t, d[t.id], port),
      })),
      {
        label: "Reset to Default",
        action: async () =>
          report(await api.resetCliToolSettings("claude"), "Settings reset successfully!"),
      },
    ],
  });
}

// ─── Status readers for the other tools ──────────────────────────────────────

/** Our first Droid custom model: the active `<prefix>0`, else any known prefix. */
function findDroidCustomModel(settings) {
  const models = settings?.customModels || [];
  return (
    models.find((m) => m.id === `${ACTIVE.customModelIdPrefix}0`) ||
    models.find((m) => MODEL_ID_PREFIXES.some((p) => m.id?.startsWith(p)))
  );
}

/** Our OpenClaw provider (any known key) and the model its primary points at. */
function readOpenClawEntry(settings) {
  const providers = settings?.models?.providers || {};
  const provider = CLIENT_KEYS.map((k) => providers[k]).find(Boolean);
  const raw = settings?.agents?.defaults?.model?.primary;
  const primary = typeof raw === "string" ? raw : "";
  const key = CLIENT_KEYS.find((k) => primary.startsWith(`${k}/`));
  const model = key ? primary.slice(key.length + 1) : provider?.models?.[0]?.id || "";
  return { provider, model };
}

/** OpenCode: an active model, optional extra models and a subagent model. */
async function pickOpenCodeModels() {
  // Pick first model (also becomes active model by default)
  const firstModel = await pickModel("Select Active Model (OpenCode)", "");
  if (!firstModel) return null;

  const models = [firstModel];
  while (await confirm(`Add another model? (current: ${models.length})`)) {
    const next = await pickModel(`Add Model #${models.length + 1}`, models.join(", "));
    if (!next) break;
    if (!models.includes(next)) models.push(next);
  }

  let subagentModel = firstModel;
  if (await confirm(`Set a different subagent model? (default: ${firstModel})`)) {
    subagentModel = (await pickModel("Select Subagent Model", firstModel)) || firstModel;
  }
  return { models, activeModel: firstModel, subagentModel };
}

/** One model, sent as `{ model }`. */
const pickOneModel = (title, current) => async () => {
  const model = await pickModel(title, current);
  return model ? { model } : null;
};

/**
 * Tools configured with a base URL, an API key and the picked model(s).
 * `product` names the menu title and the not-installed status; `name` the
 * status messages; `details` the extra status lines once configured.
 */
const TOOLS = [
  {
    id: "codex",
    label: "Codex CLI",
    product: "Codex CLI",
    name: "Codex",
    icon: "🤖",
    pick: pickOneModel("Select Codex Model", "cx/claude-sonnet-4-5-20250929"),
    details: ({ config }) => [
      // Parse base_url and model from raw TOML string
      ...line("Endpoint: ", config?.match(/base_url\s*=\s*"([^"]+)"/)?.[1], COLORS.cyan),
      ...line("Model:    ", config?.match(/^model\s*=\s*"([^"]+)"/m)?.[1], COLORS.dim),
    ],
  },
  {
    id: "droid",
    label: "Factory Droid",
    product: "Factory Droid",
    name: "Factory Droid",
    icon: "🤖",
    pick: pickOneModel("Select Droid Model", "cc/claude-sonnet-4-5-20250929"),
    details: ({ settings }) => {
      const custom = findDroidCustomModel(settings);
      return [
        ...line("Endpoint: ", custom?.baseUrl, COLORS.cyan),
        ...line("Model:    ", custom?.model, COLORS.dim),
      ];
    },
  },
  {
    id: "openclaw",
    label: "Open Claw",
    product: "Open Claw",
    name: "Open Claw",
    icon: "🦞",
    pick: pickOneModel("Select OpenClaw Model", "cc/claude-sonnet-4-5-20250929"),
    details: ({ settings }) => {
      const { provider, model } = readOpenClawEntry(settings);
      return [
        ...line("Endpoint: ", provider?.baseUrl, COLORS.cyan),
        ...line("Model:    ", model, COLORS.dim),
      ];
    },
  },
  {
    id: "opencode",
    label: "OpenCode",
    product: "OpenCode CLI",
    name: "OpenCode",
    icon: "💻",
    pick: pickOpenCodeModels,
    details: ({ opencode }) => [
      ...line("Endpoint: ", opencode?.baseURL, COLORS.cyan),
      ...line("Active:   ", opencode?.activeModel, COLORS.dim),
      ...line(
        "Models:   ",
        Array.isArray(opencode?.models) && opencode.models.join(", "),
        COLORS.dim,
      ),
    ],
  },
  {
    id: "hermes",
    label: "Hermes",
    product: "Hermes Agent",
    name: "Hermes",
    icon: "⚡",
    pick: pickOneModel("Select Hermes Model", ""),
    details: ({ settings }) => [
      ...line("Endpoint: ", settings?.model?.base_url, COLORS.cyan),
      ...line("Model:    ", settings?.model?.default, COLORS.dim),
    ],
  },
];

async function buildToolHeader(tool) {
  const result = await api.getCliToolSettings(tool.id);
  if (!result.success) return FAILED_TO_LOAD;
  if (!result.data.installed) {
    return `Status:   ${COLORS.red}✗ ${tool.product} not installed${COLORS.reset}`;
  }
  if (!result.data.hasTokenhop) return NOT_CONFIGURED;
  return [CONFIGURED, ...tool.details(result.data)].join("\n");
}

async function toolQuickSetup(tool, port) {
  // Pick first: under hashed storage resolving the key may create one.
  const picked = await tool.pick();
  if (!picked) return;
  const target = await getEndpointAndKey(port, tool.product);
  if (!target) return;
  const result = await api.applyCliToolSettings(tool.id, {
    baseUrl: target.endpoint,
    apiKey: target.apiKey,
    ...picked,
  });
  await report(result, `${tool.name} setup completed!`);
}

async function showToolMenu(tool, port, breadcrumb) {
  await showMenuWithBack({
    title: `${tool.icon} ${tool.product} Settings`,
    breadcrumb,
    headerContent: () => buildToolHeader(tool),
    items: [
      { label: "⚡ Quick Setup", action: () => toolQuickSetup(tool, port) },
      {
        label: "Reset to Default",
        action: async () =>
          report(await api.resetCliToolSettings(tool.id), `${tool.name} settings reset!`),
      },
    ],
  });
}

// ─── Main CLI Tools Menu ──────────────────────────────────────────────────────

/**
 * Main CLI Tools menu
 * @param {number} port
 * @param {Array<string>} breadcrumb
 */
async function showCliToolsMenu(port, breadcrumb = []) {
  const { endpoint } = await getEndpoint(port);
  await showMenuWithBack({
    title: "🔧 CLI Tools",
    breadcrumb,
    headerContent: `Configure CLI tools to use ${ACTIVE.name}\nEndpoint: ${endpoint}`,
    items: [
      {
        label: "Claude Code",
        action: () => showClaudeCodeMenu(port, [...breadcrumb, "Claude Code"]),
      },
      ...TOOLS.map((tool) => ({
        label: tool.label,
        action: () => showToolMenu(tool, port, [...breadcrumb, tool.label]),
      })),
    ],
  });
}

module.exports = {
  showCliToolsMenu,
  findDroidCustomModel,
  readOpenClawEntry,
  // Test surface for unit tests; not used by the CLI runtime paths.
  __test__: { resolveApiKey, toolQuickSetup, claudeSelectModel, TOOLS },
};
