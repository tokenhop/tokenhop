// Resolve valid thinking levels per model — drives UI level picker (suffix "model(level)").
// Reuses capabilities.js (thinkingFormat/canDisable) so this file only maps format→levels (DRY).
import { canTurnThinkingOff, getCapabilitiesForModel } from "./capabilities.js";
import { matchPattern } from "./pricing.js";
import { resolveKiroEffortPath } from "../config/kiroConstants.js";

// Shared level sets (deduped) — verified against provider docs + wire in thinkingUnified.applyFormat.
const L = {
  base: ["none", "low", "medium", "high"], // qwen, step, hunyuan, gemini-budget
  onOff: ["none", "thinking"], // zai (binary), minimax (adaptive)
  openai: ["none", "minimal", "low", "medium", "high", "xhigh"], // GPT-5.x / o-series (no "max")
  levelMax: ["none", "low", "medium", "high", "max"], // claude-adaptive, kimi
  levelMaxX: ["none", "low", "medium", "high", "xhigh", "max"], // claude-budget and verified claude-adaptive
  gemini: ["minimal", "low", "medium", "high"], // gemini-3 thinkingLevel (no disable)
  hiMax: ["none", "high", "max"], // deepseek (low/med→high, xhigh→max)
};

// thinkingFormat → valid selectable levels (source of truth for UI options).
const FORMAT_LEVELS = {
  openai: L.openai,
  "claude-adaptive": L.levelMax,
  "claude-budget": L.levelMaxX,
  "gemini-level": L.gemini,
  "gemini-budget": L.base,
  zai: L.onOff,
  qwen: L.base,
  kimi: L.levelMax,
  deepseek: L.hiMax,
  commandcode: ["none", "low", "medium", "high", "xhigh", "max"],
  minimax: L.onOff,
  mimo: L.onOff,
  hunyuan: L.base,
  step: L.base,
};

const CODEX_GPT_5_6_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

// Model-name pattern overrides (glob, first match wins) — more precise than format default.
const PATTERN_THINKING = [
  { pattern: "*gemini-4-argon*", levels: ["low", "medium", "high"] },
  // Kimi K3 accepts only low/high/max; a defaulting client sends "medium",
  // which K3 hosts reject with 400. thinkingUnified clamps to this set.
  { pattern: "*kimi-k3", levels: ["none", "low", "high", "max"] },
  { pattern: "*kimi-k3-*", levels: ["none", "low", "high", "max"] },
  { pattern: "k3", levels: ["none", "low", "high", "max"] },
  { provider: "codex", pattern: "*gpt-6*", levels: CODEX_GPT_5_6_LEVELS },
  { provider: "codex", pattern: "*gpt-5.6-sol*", levels: [...CODEX_GPT_5_6_LEVELS, "ultra"] },
  { provider: "codex", pattern: "*gpt-5.6-terra*", levels: [...CODEX_GPT_5_6_LEVELS, "ultra"] },
  { provider: "codex", pattern: "*gpt-5.6-luna*", levels: CODEX_GPT_5_6_LEVELS },
  { pattern: "*codex*", levels: ["low", "medium", "high", "xhigh"] }, // codex cannot disable thinking
  // DeepSeek v4.* (Alibaba MaaS, probed live): effort low|medium|high|xhigh|max
  // all 200 via output_config.effort; "none" is a 400 on the anthropic route
  // (disable thinking instead). none kept for the picker = disable.
  { pattern: "*deepseek-v4.*", levels: ["none", "low", "medium", "high", "xhigh", "max"] },
  // codebuddy-cn per-model effort sets — the server's product-config payload
  // publishes `reasoning.supportedEfforts` per model. NOTE: the chat endpoint
  // accepts any level you send (probed none/minimal/low/medium/high/xhigh/max
  // → all 200), but values outside a model's supportedEfforts are silently
  // clamped, so the declared set stays authoritative for the picker. Models
  // that publish no supportedEfforts (glm-5.1 / glm-5v-turbo / kimi-k2.x /
  // minimax-m3) fall through to the openai format default; kimi-k3-1 takes the K3
  // low/high/max set above.
  { provider: "codebuddy-cn", pattern: "glm-5.3*", levels: ["low", "high", "max"] },
  { provider: "codebuddy-cn", pattern: "glm-5.2", levels: ["high", "xhigh"] },
  { provider: "codebuddy-cn", pattern: "deepseek-v4*", levels: ["low", "high", "xhigh"] },
  { provider: "codebuddy-cn", pattern: "hy3*", levels: ["low", "high"] },
  { provider: "codebuddy-cn", pattern: "hy4*", levels: ["high"] },
  // codebuddy-intl rides the same gateway catalog, so its deepseek levels match.
  { provider: "codebuddy-intl", pattern: "deepseek-v4*", levels: ["low", "high", "xhigh"] },
];

// Returns valid thinking levels for a model, or null when the model has no reasoning.
export function getThinkingLevels(provider, model) {
  if (provider === "kiro" && resolveKiroEffortPath(model) === null) return null;
  const caps = getCapabilitiesForModel(provider, model);
  if (!caps.reasoning) return null;
  const hit = PATTERN_THINKING.find(
    (entry) =>
      (!entry.provider || entry.provider === provider) && matchPattern(entry.pattern, model),
  );
  let levels = hit?.levels || FORMAT_LEVELS[caps.thinkingFormat] || L.base;
  if (!hit && caps.thinkingFormat === "claude-adaptive" && caps.thinkingXhigh) levels = L.levelMaxX;
  if (!canTurnThinkingOff(provider, model)) levels = levels.filter((l) => l !== "none");
  return levels;
}
