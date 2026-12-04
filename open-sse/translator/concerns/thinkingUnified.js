// Unified thinking normalization: extract client intent → apply provider-native format.
// Config-driven: thinking format/limits come from capabilities.js + registry transport,
// never hardcoded per-model here.

import {
  getCapabilitiesForModel,
  isOfficialClaudeProvider,
  usesBetweenToolsOff,
} from "../../providers/capabilities.js";
import { getThinkingLevels } from "../../providers/thinkingLevels.js";
import { PROVIDERS } from "../../providers/index.js";
import {
  LEVEL_TO_BUDGET,
  budgetToLevel,
  effortToBudget,
  effortToThinkingLevel,
} from "./thinking.js";

// Map a target wire-format to its native thinking format (when capability has none).
const FORMAT_TO_NATIVE = {
  openai: "openai",
  "openai-responses": "openai",
  "openai-response": "openai",
  codex: "openai",
  claude: "claude-budget",
  gemini: "gemini-budget",
  "gemini-cli": "gemini-budget",
  vertex: "gemini-budget",
  antigravity: "gemini-budget",
  kiro: "kiro",
  commandcode: "commandcode",
};

// Strip a trailing thinking suffix "model(value)" → "model" (no-op when absent).
export function stripThinkingSuffix(model) {
  if (typeof model !== "string") return model;
  const m = model.match(/^(.*)\([^()]+\)\s*$/);
  return m ? m[1].trim() : model;
}

// Parse model-name suffix "model(value)" → { cleanModel, override }.
// value: level name (high) | number (8192) | auto | none. null override when absent.
export function parseSuffix(model) {
  if (typeof model !== "string") return { cleanModel: model, override: null };
  const m = model.match(/^(.*)\(([^()]+)\)\s*$/);
  if (!m) return { cleanModel: model, override: null };
  const cleanModel = m[1].trim();
  const raw = m[2].trim().toLowerCase();
  if (raw === "none" || raw === "off") return { cleanModel, override: { mode: "none" } };
  if (raw === "auto") return { cleanModel, override: { mode: "auto" } };
  if (raw === "ultra") return { cleanModel, override: { mode: "level", level: raw } };
  if (/^\d+$/.test(raw)) return { cleanModel, override: { mode: "budget", budget: Number(raw) } };
  if (LEVEL_TO_BUDGET[raw] !== undefined)
    return { cleanModel, override: { mode: "level", level: raw } };
  return { cleanModel, override: null };
}

// Extract unified thinking intent from a request body (post-translation, mixed shapes).
// Returns { mode, budget?, level? } or null when no thinking intent present.
export function extractThinking(body) {
  if (!body || typeof body !== "object") return null;

  // Claude output_config.effort (explicit) — priority over adaptive thinking
  const oc = body.output_config?.effort;
  if (typeof oc === "string" && oc) {
    const e = oc.toLowerCase();
    if (e === "none" || e === "off") return { mode: "none" };
    if (e === "auto") return { mode: "auto" };
    return { mode: "level", level: e };
  }

  // OpenAI chat / Responses shape — check effort first (zai sends both thinking object and reasoning.effort)
  const effort =
    body.reasoning_effort ?? (typeof body.reasoning === "object" ? body.reasoning?.effort : null);
  if (typeof effort === "string" && effort) {
    const e = effort.toLowerCase();
    if (e === "none" || e === "off") return { mode: "none" };
    if (e === "auto") return { mode: "auto" };
    return { mode: "level", level: e };
  }

  // Claude shape
  const t = body.thinking;
  if (t && typeof t === "object") {
    if (t.type === "disabled") return { mode: "none" };
    if (t.type === "adaptive" || t.type === "enabled") {
      const budget = Number(t.budget_tokens);
      if (Number.isFinite(budget) && budget > 0) return { mode: "budget", budget };
      return { mode: "auto" };
    }
  }

  // Gemini shape (top-level, generationConfig, or request envelope)
  const tc =
    body.thinkingConfig ||
    body.generationConfig?.thinkingConfig ||
    body.request?.generationConfig?.thinkingConfig;
  if (tc && typeof tc === "object") {
    if (typeof tc.thinkingLevel === "string")
      return { mode: "level", level: tc.thinkingLevel.toLowerCase() };
    const tb = Number(tc.thinkingBudget);
    if (Number.isFinite(tb)) {
      if (tb === 0) return { mode: "none" };
      if (tb < 0) return { mode: "auto" };
      return { mode: "budget", budget: tb };
    }
  }

  // Qwen shape
  if (body.enable_thinking === false) return { mode: "none" };
  if (body.enable_thinking === true) {
    const tb = Number(body.thinking_budget);
    if (Number.isFinite(tb) && tb > 0) return { mode: "budget", budget: tb };
    return { mode: "auto" };
  }

  return null;
}

// Capture thinking intent from a body. Alias of extractThinking, named for clarity
// at the call-site where intent is snapshotted before format translation.
export const captureThinking = extractThinking;

const NATIVE_ONLY_FORMATS = new Set([
  "gemini-level",
  "gemini-budget",
  "claude-budget",
  "claude-adaptive",
  "kiro",
]);

function resolveFormat(targetFormat, model, provider) {
  if (targetFormat === "commandcode") return "commandcode";
  const providerFmt = provider ? PROVIDERS[provider]?.thinkingFormat : null;
  if (providerFmt) return providerFmt;
  const caps = getCapabilitiesForModel(provider, model);
  const isOpenAIWire = targetFormat === "openai" || targetFormat === "openai-responses";
  if (caps.thinkingFormat && !(isOpenAIWire && NATIVE_ONLY_FORMATS.has(caps.thinkingFormat))) {
    return caps.thinkingFormat;
  }
  return FORMAT_TO_NATIVE[targetFormat] || "openai";
}

// Convert unified config to a budget number (for budget-based formats).
function toBudget(cfg, range) {
  let budget;
  if (cfg.mode === "budget") budget = cfg.budget;
  else if (cfg.mode === "level") budget = effortToBudget(cfg.level);
  else if (cfg.mode === "auto") return -1;
  if (!Number.isFinite(budget)) return undefined;
  if (range) {
    if (range.min != null && budget < range.min) budget = range.min;
    if (range.max != null && budget > range.max) budget = range.max;
  }
  return budget;
}

// Budget for formats that require a concrete budget_tokens whenever thinking is
// enabled (Anthropic-style enabled shape): auto has no budget of its own, so it
// maps to the "high" level budget clamped by the model range — the same default
// the gemini-level and claude-adaptive branches use for auto.
function toConcreteBudget(cfg, range) {
  return toBudget(cfg.mode === "auto" ? { mode: "level", level: "high" } : cfg, range);
}

// Convert unified config to a discrete level string.
function toLevel(cfg) {
  if (cfg.mode === "level") return cfg.level;
  if (cfg.mode === "budget") return budgetToLevel(cfg.budget) || "medium";
  if (cfg.mode === "auto") return "auto";
  return null;
}

function normalizeOpenAILevel(level, supportedLevels) {
  if (level !== "max" && level !== "ultra") return level;
  if (supportedLevels?.includes(level)) return level;
  if (level === "ultra" && supportedLevels?.includes("max")) return "max";
  return "xhigh";
}

function toGeminiThinkingLevel(cfg) {
  const raw = cfg.mode === "auto" ? "high" : toLevel(cfg) || "high";
  return effortToThinkingLevel(raw);
}

// Anthropic `output_config.effort` has no "minimal" level (the "none" clamp for
// models that cannot disable thinking), so it maps to the lowest, "low".
function toClaudeEffort(level, keepXhigh) {
  if (level === "xhigh" && keepXhigh) return level;
  // ponytail: unflagged adaptive models still clamp xhigh to high; expand verified
  // per-model thinkingXhigh metadata when auditing their effort support.
  if (level === "xhigh" || level === "auto") return "high";
  if (level === "minimal") return "low";
  return level;
}

// between_tools (thinking off, e.g. Sonnet 5.5) accepts effort low/medium/high only and
// takes no other thinking field (no display). No usable client effort → "low", the
// same depth the model ran at before between_tools existed.
const BETWEEN_TOOLS_EFFORTS = new Set(["low", "medium", "high"]);
function applyBetweenTools(body, effort) {
  body.thinking = { type: "between_tools" };
  let level = effort === "xhigh" || effort === "max" ? "high" : effort;
  if (!BETWEEN_TOOLS_EFFORTS.has(level)) level = "low";
  body.output_config = { effort: level };
}

// Kimi wire enum, ordered low→high. K3 accepts only low/high/max, so levels
// must clamp into the model's supported set (nearest level; ties round up,
// e.g. medium → high on K3).
const KIMI_EFFORT_ORDER = ["low", "medium", "high", "max"];

function clampKimiEffort(level, supportedLevels) {
  if (!Array.isArray(supportedLevels) || supportedLevels.includes(level)) return level;
  const idx = KIMI_EFFORT_ORDER.indexOf(level);
  if (idx < 0) return level;
  let best = null;
  let bestDist = Infinity;
  for (const cand of KIMI_EFFORT_ORDER) {
    if (!supportedLevels.includes(cand)) continue;
    const dist = Math.abs(KIMI_EFFORT_ORDER.indexOf(cand) - idx);
    // ascending iteration: a distance tie keeps the later (higher) candidate
    if (dist <= bestDist) {
      best = cand;
      bestDist = dist;
    }
  }
  return best ?? level;
}

function toKimiReasoningEffort(cfg, supportedLevels) {
  const level = toLevel(cfg);
  if (level === "auto") return "high";
  if (level === "minimal") return "low";
  if (level === "xhigh") return "max";
  if (["low", "medium", "high", "max"].includes(level))
    return clampKimiEffort(level, supportedLevels);
  return null;
}

const GEMINI_LEVEL_OUTPUT_FLOOR = {
  minimal: 4096,
  low: 8192,
  medium: 16384,
  high: 65535,
};

function geminiBudgetOutputFloor(budget) {
  if (budget === -1) return 32768;
  if (!Number.isFinite(budget)) return 32768;
  if (budget <= 1024) return 8192;
  if (budget <= 8192) return 16384;
  if (budget <= 24576) return 32768;
  return 65535;
}

function geminiLevelOutputFloor(level) {
  return GEMINI_LEVEL_OUTPUT_FLOOR[level] || GEMINI_LEVEL_OUTPUT_FLOOR.high;
}

// Gemini nests thinkingConfig under generationConfig. gemini-cli / antigravity wrap
// the whole request in a { request: { generationConfig } } envelope — target the
// envelope's generationConfig when present, else the top-level one.
function getGeminiGenerationConfig(body) {
  if (body.request && typeof body.request === "object") {
    if (!body.request.generationConfig || typeof body.request.generationConfig !== "object") {
      body.request.generationConfig = {};
    }
    return body.request.generationConfig;
  }
  if (!body.generationConfig || typeof body.generationConfig !== "object") {
    body.generationConfig = {};
  }
  return body.generationConfig;
}

function setGeminiThinking(body, tc) {
  const gc = getGeminiGenerationConfig(body);
  gc.thinkingConfig = tc;
}

function ensureGeminiOutputFloor(body, floor, caps) {
  const cap = Number.isFinite(caps?.maxOutput) ? caps.maxOutput : floor;
  const target = Math.min(floor, cap);
  const gc = getGeminiGenerationConfig(body);
  const current = Number(gc.maxOutputTokens);
  if (!Number.isFinite(current) || current < target) {
    gc.maxOutputTokens = target;
  }
}

// Strip every known thinking field from a body (used before re-applying / when unsupported).
function stripAll(body) {
  delete body.thinking;
  delete body.reasoning_effort;
  delete body.reasoning;
  delete body.thinkingConfig;
  delete body.enable_thinking;
  delete body.thinking_budget;
  delete body.output_config;
  if (body.generationConfig) delete body.generationConfig.thinkingConfig;
  if (body.request?.generationConfig) delete body.request.generationConfig.thinkingConfig;
  if (body.params && typeof body.params === "object") {
    delete body.params.reasoning_effort;
    delete body.params.thinking;
  }
}

// Apply unified thinking config to body in the resolved provider-native format.
function applyFormat(fmt, body, cfg, caps, supportedLevels, display) {
  const none = cfg.mode === "none";
  const canDisable = caps.thinkingCanDisable !== false;
  // Model cannot disable thinking → clamp "none" to minimal effort instead.
  const eff = none && !canDisable ? { mode: "level", level: "minimal" } : cfg;

  switch (fmt) {
    case "openai": {
      if (none && canDisable) {
        body.reasoning_effort = "none";
        break;
      }
      const level = toLevel(eff);
      if (level) body.reasoning_effort = normalizeOpenAILevel(level, supportedLevels);
      break;
    }
    case "claude-adaptive": {
      if (none && canDisable) {
        body.thinking = { type: "disabled" };
        break;
      }
      // Models that can disable thinking need the explicit adaptive switch.
      // Permanently adaptive models such as Fable 5.1 accept effort directly.
      if (canDisable) body.thinking = { type: "adaptive", ...(display ? { display } : {}) };
      else delete body.thinking;
      body.output_config = { effort: toClaudeEffort(toLevel(eff), caps.thinkingXhigh) };
      break;
    }
    case "claude-budget": {
      if (none && canDisable) {
        body.thinking = { type: "disabled" };
        break;
      }
      // Anthropic requires budget_tokens whenever thinking.type is "enabled",
      // so auto must resolve to a concrete budget, never {type:"enabled"} alone.
      const budget = toConcreteBudget(eff, caps.thinkingRange);
      body.thinking = {
        type: "enabled",
        budget_tokens: budget || 8192,
        ...(display ? { display } : {}),
      };
      break;
    }
    case "gemini-level": {
      const level = none ? "minimal" : toGeminiThinkingLevel(eff);
      setGeminiThinking(body, { thinkingLevel: level, includeThoughts: level !== "minimal" });
      ensureGeminiOutputFloor(body, geminiLevelOutputFloor(level), caps);
      break;
    }
    case "gemini-budget": {
      if (none && canDisable) {
        setGeminiThinking(body, { thinkingBudget: 0, includeThoughts: false });
        break;
      }
      const budget = toBudget(eff, caps.thinkingRange);
      setGeminiThinking(body, { thinkingBudget: budget ?? -1, includeThoughts: true });
      ensureGeminiOutputFloor(body, geminiBudgetOutputFloor(budget ?? -1), caps);
      break;
    }
    case "zai": {
      // Z.ai ignores thinking.disabled → must use enable_thinking:false to turn off.
      if (none && canDisable) {
        body.enable_thinking = false;
        delete body.thinking;
        break;
      }
      body.thinking = { type: "enabled" };
      // reasoning_effort is only read by z.ai from GLM-5.2 onward — older GLM ignores it
      // (see thinkingEffortSupported in capabilities.js). Skip on unsupported models so we
      // don't send a field the API doesn't recognize.
      if (caps.thinkingEffortSupported) {
        const zaiLvl = toLevel(eff);
        // GLM-5.3 only accepts exactly low|high|max (anything else errors); GLM-5.2 accepts
        // a wider set but z.ai maps low/medium->high and xhigh->max server-side anyway, so
        // this 3-value mapping matches both.
        body.reasoning_effort =
          zaiLvl === "low" || zaiLvl === "minimal"
            ? "low"
            : zaiLvl === "high" || zaiLvl === "medium"
              ? "high"
              : "max";
      }
      break;
    }
    case "qwen": {
      if (none && canDisable) {
        body.enable_thinking = false;
        break;
      }
      body.enable_thinking = true;
      const budget = toBudget(eff, caps.thinkingRange);
      if (Number.isFinite(budget) && budget > 0) body.thinking_budget = budget;
      break;
    }
    case "deepseek": {
      if (none && canDisable) {
        body.thinking = { type: "disabled" };
        break;
      }
      body.thinking = { type: "enabled" };
      // DeepSeek: low/medium→high, xhigh/max→max.
      const level = toLevel(eff);
      body.reasoning_effort = level === "xhigh" || level === "max" ? "max" : "high";
      break;
    }
    case "kimi": {
      if (none && canDisable) {
        body.thinking = { type: "disabled" };
        break;
      }
      const effort = toKimiReasoningEffort(eff, supportedLevels);
      if (effort) body.reasoning_effort = effort;
      break;
    }
    case "minimax": {
      // M3 adaptive; M2.x cannot disable (handled via canDisable clamp).
      body.thinking = { type: none && canDisable ? "disabled" : "adaptive" };
      break;
    }
    case "mimo":
      // MiMo previews: binary thinking.type switch, no effort levels.
      body.thinking = { type: none && canDisable ? "disabled" : "enabled" };
      break;
    case "hunyuan": {
      if (none && canDisable) {
        body.thinking = { type: "disabled" };
        break;
      }
      const budget = toConcreteBudget(eff, caps.thinkingRange);
      body.thinking = { type: "enabled", budget_tokens: budget || 8192 };
      break;
    }
    case "step": {
      if (none && canDisable) break;
      const level = toLevel(eff);
      if (level) body.reasoning_effort = level === "xhigh" || level === "max" ? "high" : level;
      break;
    }
    case "tokenrouter": {
      // TokenRouter's reasoning_effort enum is low/medium/high/xhigh/max — it rejects
      // "none"/"auto" with a 400 and supports "max" natively (no clamp like openai).
      // "none" → omit the field so the upstream default applies; pass levels through.
      if (none || eff.mode === "auto") break;
      const level = toLevel(eff);
      if (level) body.reasoning_effort = level;
      break;
    }
    case "kiro":
      // Kiro thinking handled via system-tag injection in openai-to-kiro.js; no body field here.
      break;
    case "commandcode": {
      // Native CLI sends reasoning_effort inside params of the /alpha/generate envelope.
      if (!body.params || typeof body.params !== "object") body.params = {};
      if (none && canDisable) {
        delete body.params.reasoning_effort;
        break;
      }
      const level = toLevel(eff);
      if (level) body.params.reasoning_effort = level;
      break;
    }
    default:
      break;
  }
}

// Public entry: normalize thinking for the resolved target format.
// Mutates and returns body. No-op when model has no reasoning capability.
// `intent` is a pre-captured config (from captureThinking on the original body);
// falls back to extracting from the current body when omitted.
export function applyThinking(targetFormat, model, body, provider = null, intent = undefined) {
  if (!body || typeof body !== "object") return body;

  const { cleanModel, override } = parseSuffix(model);
  const cfg = override || intent || extractThinking(body);
  const caps = getCapabilitiesForModel(provider, cleanModel);

  // Model cannot reason → strip any stray thinking fields.
  if (!caps.reasoning) {
    stripAll(body);
    return body;
  }
  if (!cfg) return body;

  const fmt = resolveFormat(targetFormat, cleanModel, provider);
  const supportedLevels = getThinkingLevels(provider, cleanModel);
  // Anthropic's `display` (summarized | omitted) decides whether thinking text
  // comes back at all; keep what the client asked for instead of resetting it.
  const display = typeof body.thinking?.display === "string" ? body.thinking.display : undefined;
  const claude = fmt === "claude-adaptive" || fmt === "claude-budget";
  const { effort, ...outputConfig } = claude ? body.output_config || {} : {};
  const disabledThinking = body.thinking;
  const disabled =
    !override &&
    fmt === "claude-adaptive" &&
    caps.thinkingEnabledRejected &&
    caps.thinkingCanDisable !== false &&
    isOfficialClaudeProvider(provider) &&
    disabledThinking?.type === "disabled";
  const betweenTools =
    fmt === "claude-adaptive" && cfg.mode === "none" && usesBetweenToolsOff(provider, caps);
  stripAll(body);
  if (betweenTools) {
    applyBetweenTools(body, effort);
  } else if (disabled) {
    // Explicit disable + effort is an upstream decision, not a request to re-enable.
    body.thinking = disabledThinking;
    if (effort != null) body.output_config = { effort };
  } else {
    applyFormat(fmt, body, cfg, caps, supportedLevels, display);
  }
  if (claude && Object.keys(outputConfig).length) {
    body.output_config = { ...outputConfig, ...body.output_config };
  }
  return body;
}
