import { getModelsByProviderId } from "../../config/providerModels.js";

/**
 * Calculate remaining percentage
 * @param {number} used - Used amount
 * @param {number} total - Total amount
 * @returns {number} Remaining percentage (0-100)
 */
export function calculatePercentage(used, total) {
  if (!total || total === 0) return 0;
  if (!used || used < 0) return 100;
  if (used >= total) return 0;

  return Math.round(((total - used) / total) * 100);
}

// Fields every quota row carries.
function baseRow(name, quota) {
  return {
    name,
    used: quota.used || 0,
    total: quota.total || 0,
    resetAt: quota.resetAt || null,
  };
}

// Providers that report a 0-100 remainingPercentage. Never forward an absolute
// `remaining` for these: getRemainingPercentage / QuotaTable read it as a percentage.
function percentageRow(name, quota) {
  return { ...baseRow(name, quota), remainingPercentage: quota.remainingPercentage };
}

// Antigravity rows keep their model key so the dashboard can order them by registry.
function antigravityRow(name, modelKey, quota) {
  return {
    name,
    modelKey,
    used: quota.used || 0,
    total: quota.total || 0,
    resetAt: quota.resetAt || null,
    remainingPercentage: quota.remainingPercentage,
  };
}

const CODEX_QUOTA_NAMES = {
  spark_session: "Spark (5h)",
  spark_weekly: "Spark (Weekly)",
  weekly: "Weekly",
  review_session: "Review (5h)",
  review_weekly: "Review (Weekly)",
};

const QODER_QUOTA_NAMES = { user: "Personal", organization: "Organization" };

// Per-provider row builders for the `data.quotas` map. A builder returning null drops the
// row. Providers not listed here use baseRow.
const ROW_BUILDERS = {
  codex: (quotaType, quota) => ({
    name:
      quotaType === "session"
        ? quota.windowMinutes >= 6000
          ? "Weekly"
          : "5h"
        : CODEX_QUOTA_NAMES[quotaType] || quotaType,
    quotaType,
    used: quota.used || 0,
    total: quota.total || 0,
    remaining: quota.remaining,
    resetAt: quota.resetAt || null,
  }),

  // Qoder ships a `user` quota and (optionally) an `organization` quota, both
  // {total, used, remaining, unit, resetAt}. Skip an organization bucket when its total
  // is 0: most personal accounts have none and "0/0" is misleading. Qoder's `remaining`
  // is an absolute credit count, so it is not forwarded (see percentageRow); the
  // percentage comes from used/total instead.
  qoder: (quotaType, quota) => {
    if (quotaType === "organization" && (!quota || (Number(quota.total) || 0) === 0)) {
      return null;
    }
    return {
      name: QODER_QUOTA_NAMES[quotaType] || quotaType,
      used: quota.used || 0,
      total: quota.total || 0,
      unit: quota.unit,
      resetAt: quota.resetAt || null,
    };
  },

  claude: (name, quota) => ({
    name,
    used: quota.used || 0,
    total: quota.total || 0,
    remaining:
      quota.remaining !== undefined
        ? quota.remaining
        : Math.max(0, (quota.total || 100) - (quota.used || 0)),
    remainingPercentage:
      quota.remainingPercentage !== undefined
        ? quota.remainingPercentage
        : calculatePercentage(quota.used, quota.total),
    resetAt: quota.resetAt || null,
  }),

  // Vercel returns a currency credit balance. The 'Remaining (USD)' row needs an explicit
  // remainingPercentage: used/total would compute the wrong direction (95.5/100 → 4%).
  "vercel-ai-gateway": percentageRow,

  // CodeBuddy CN mixes recurring refill packs ("Monthly"/"Weekly"/...) with one-shot bonus
  // packs ("Bonus Pack N"). `recurring` lets the UI show "Expires in" for bonus packs,
  // whose resetAt is a hard expiry, instead of "Reset in".
  "codebuddy-cn": (name, quota) => ({
    ...baseRow(name, quota),
    recurring: quota.recurring !== false,
  }),

  // Grok Build credits (on-demand window + prepaid balance).
  "grok-cli": percentageRow,

  // Per-window rows (5h, Monthly, …; legacy Weekly/Ratelimit) from /v1/usages.
  kimi: percentageRow,

  // Credit balance.
  deepseek: (name, quota) => ({
    ...percentageRow(name, quota),
    isCreditBalance: quota.isCreditBalance ?? true,
    currency:
      quota.currency ||
      (name.includes("(") ? name.slice(name.indexOf("(") + 1, name.indexOf(")")) : "USD"),
  }),

  // Session (5h) / Weekly (7d) usage % from ollama.com/api/usage.
  ollama: percentageRow,

  // Edit predictions + optional hosted model_requests; unlimited uses remainingPercentage.
  zed: (name, quota) => ({ ...percentageRow(name, quota), unlimited: quota.unlimited }),

  // github, kiro, groq (absolute used/total; calculatePercentage derives the bar) and
  // unknown providers fall back to baseRow.
};

const ANTIGRAVITY_WEEKLY_KEYS = new Set(["gemini_weekly", "claude_gpt_weekly"]);

// Lowest-remaining entry of a model family, shown as the family's single bar.
function antigravityFamilyRow(name, modelKey, entries) {
  if (!entries.length) return [];
  const rep = entries.reduce((min, cur) =>
    (cur[1].remainingPercentage ?? 100) < (min[1].remainingPercentage ?? 100) ? cur : min,
  )[1];
  return [antigravityRow(name, modelKey, rep)];
}

function parseAntigravityQuotas(quotas) {
  const entries = Object.entries(quotas);
  const isImage = ([k]) => k.includes("image");
  const isGemini = ([k]) => k.startsWith("gemini-") && !k.includes("image");
  const isClaude = ([k]) => k.startsWith("claude-");
  const isWeekly = ([k]) => ANTIGRAVITY_WEEKLY_KEYS.has(k);
  const isOther = (e) => !isGemini(e) && !isClaude(e) && !isImage(e) && !isWeekly(e);
  const ownRows = (filter) =>
    entries
      .filter(filter)
      .map(([modelKey, quota]) => antigravityRow(quota.displayName || modelKey, modelKey, quota));
  return [
    ...antigravityFamilyRow("Gemini (Flash / Pro)", "gemini", entries.filter(isGemini)),
    ...antigravityFamilyRow("Claude (Sonnet / Opus)", "claude", entries.filter(isClaude)),
    ...ownRows(isWeekly),
    ...ownRows(isImage),
    ...ownRows(isOther),
  ];
}

/**
 * Parse provider-specific quota structures into normalized array
 * @param {string} provider - Provider name (github, antigravity, codex, kiro, claude)
 * @param {Object} data - Raw quota data from provider
 * @returns {Array<Object>} Normalized quota objects with { name, used, total, resetAt }
 */
export function parseQuotaData(provider, data) {
  if (!data || typeof data !== "object") return [];

  let normalizedQuotas = [];

  try {
    const id = provider.toLowerCase();
    if (id === "claude" && data.message) {
      normalizedQuotas.push({
        name: "error",
        used: 0,
        total: 0,
        resetAt: null,
        message: data.message,
      });
    } else if (data.quotas && id === "antigravity") {
      normalizedQuotas = parseAntigravityQuotas(data.quotas);
    } else if (data.quotas) {
      const buildRow = Object.hasOwn(ROW_BUILDERS, id) ? ROW_BUILDERS[id] : baseRow;
      for (const [name, quota] of Object.entries(data.quotas)) {
        const row = buildRow(name, quota);
        if (row) normalizedQuotas.push(row);
      }
    }
  } catch (error) {
    console.error(`Error parsing quota data for ${provider}:`, error);
    return [];
  }

  if (provider?.toLowerCase() === "claude") {
    const CLAUDE_QUOTA_ORDER = {
      "session (5h)": 0,
      "weekly (7d)": 1,
      "weekly fable (7d)": 2,
      "weekly opus (7d)": 3,
      "weekly sonnet (7d)": 4,
    };
    normalizedQuotas.sort(
      (a, b) => (CLAUDE_QUOTA_ORDER[a.name] ?? 99) - (CLAUDE_QUOTA_ORDER[b.name] ?? 99),
    );
    return normalizedQuotas;
  }

  // Sort quotas according to PROVIDER_MODELS order
  const modelOrder = getModelsByProviderId(provider);
  if (modelOrder.length > 0) {
    const orderMap = new Map(modelOrder.map((m, i) => [m.id, i]));

    normalizedQuotas.sort((a, b) => {
      // Use modelKey for antigravity (mapped to family anchor), otherwise use name
      let keyA = a.modelKey || a.name;
      let keyB = b.modelKey || b.name;
      if (keyA === "gemini") keyA = "gemini-3.8-flash-high";
      if (keyA === "claude") keyA = "claude-sonnet-4-6";
      if (keyB === "gemini") keyB = "gemini-3.8-flash-high";
      if (keyB === "claude") keyB = "claude-sonnet-4-6";
      const orderA = orderMap.get(keyA) ?? 999;
      const orderB = orderMap.get(keyB) ?? 999;
      return orderA - orderB;
    });
  }

  return normalizedQuotas;
}
