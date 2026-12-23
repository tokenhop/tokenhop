/**
 * Shared combo (model combo) handling with fallback support
 */

import { checkFallbackError, formatRetryAfter, isBillingExhausted } from "./accountFallback.js";
import { PROVIDER_ID_TO_ALIAS } from "../config/providerModels.js";
import { errorResponse, isClientAttestationDenied, unavailableResponse } from "../utils/error.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { isSameModelVendor } from "../providers/modelVendor.js";
import { extractTextContent } from "../translator/formats/gemini.js";
import { RESPONSES_ITEM } from "../translator/schema/index.js";
import { coerceResponsesOutput } from "../translator/formats/responsesApi.js";
import { pickSmoothWeighted } from "./weightedRoundRobin.js";
import { effectiveComboWeight } from "./comboWeights.js";
import { boundedMap } from "../utils/boundedMap.js";
import { probeStreamHead, watchForLateRefusal } from "../utils/streamProbe.js";
import { COMBO_HEDGE_DELAY_DEFAULT_MS, COMBO_HEDGE_DELAY_MAX_MS } from "./comboStrategy.js";
import { clearComboPins, comboPins } from "./cacheAffinity.js";
import { comboAffinityKey, pinnedCandidates, validComboPin } from "./comboAffinityOrder.js";
import {
  COMBO_STREAM_PROBE_MAX_BYTES,
  COMBO_STREAM_PROBE_MAX_MS,
} from "../config/runtimeConfig.js";

// LRU cap on per-combo rotation cursors (keys may be per-workspace).
const MAX_COMBOS_TRACKED = 1000;

// Hard capabilities = input modalities; missing one drops request data (e.g. image
// stripped). Must be prioritized.
const HARD_CAPS = new Set(["vision", "pdf", "audioInput", "videoInput"]);

// Prefixes used when flattening tool turns into plain prose for panel models.
const TOOL_CALL_PREFIX = "[Called tools: ";
const TOOL_RESULT_PREFIX = "[Tool result: ";

// Flatten tool turns into prose so panel models keep the context but can't loop
// on tools: drop the request's tools, turn tool/function results into assistant
// text, and inline assistant tool_calls names instead of the structured field.
function flattenToolHistory(messages) {
  return messages
    .filter((msg) => msg)
    .map((msg) => {
      // Responses API items carry no role: function_call / custom_tool_call and
      // their *_output become assistant prose like the chat-format branches below.
      if (
        msg.type === RESPONSES_ITEM.FUNCTION_CALL ||
        msg.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL
      ) {
        return { role: "assistant", content: `${TOOL_CALL_PREFIX}${msg.name || "tool"}]` };
      }
      if (
        msg.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT ||
        msg.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT
      ) {
        return {
          role: "assistant",
          content: `${TOOL_RESULT_PREFIX}${coerceResponsesOutput(msg.output)}]`,
        };
      }
      if (msg.role === "tool" || msg.role === "function") {
        return {
          role: "assistant",
          content: `${TOOL_RESULT_PREFIX}${extractTextContent(msg.content) || String(msg.content ?? "")}]`,
        };
      }
      if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
        const { tool_calls, ...rest } = msg;
        const names = tool_calls.map((c) => c?.function?.name || c?.name || "tool").join(", ");
        const base =
          extractTextContent(rest.content) ||
          (typeof rest.content === "string" ? rest.content : "");
        return { ...rest, content: `${base}${base ? "\n" : ""}${TOOL_CALL_PREFIX}${names}]` };
      }
      if (Array.isArray(msg.content)) {
        const hasToolUse = msg.content.some((c) => c.type === "tool_use");
        const hasToolResult = msg.content.some((c) => c.type === "tool_result");
        if (hasToolUse || hasToolResult) {
          const textParts = [];
          const toolNames = [];
          const toolResults = [];
          for (const block of msg.content) {
            if (block.type === "text" && block.text) textParts.push(block.text);
            if (block.type === "tool_use") toolNames.push(block.name || "tool");
            if (block.type === "tool_result")
              toolResults.push(extractTextContent(block.content) || String(block.content ?? ""));
          }
          const { ...rest } = msg;
          let newContent = textParts.join("\n");
          if (toolNames.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_CALL_PREFIX}${toolNames.join(", ")}]`;
          }
          if (toolResults.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_RESULT_PREFIX}${toolResults.join("\n")}]`;
          }
          return { ...rest, content: newContent };
        }
      }
      return msg;
    });
}

// Reorder combo models by capability fit. Stable; never drops a model (fallback intact).
// Tier 0: satisfies all hard capabilities. Tier 1: rest.
export function reorderByCapabilities(models, required) {
  if (!required || required.size === 0 || !Array.isArray(models) || models.length <= 1)
    return models;
  const hard = [...required].filter((c) => HARD_CAPS.has(c));

  const tierOf = (m) => {
    const slash = typeof m === "string" ? m.indexOf("/") : -1;
    const provider = slash > 0 ? m.slice(0, slash) : "";
    const model = slash > 0 ? m.slice(slash + 1) : m;
    const caps = getCapabilitiesForModel(provider, model);
    return hard.every((c) => caps[c] === true) ? 0 : 1;
  };

  // Stable sort by tier (Array.prototype.sort is stable in modern engines).
  return models
    .map((m, i) => ({ m, i, t: tierOf(m) }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.m);
}

/**
 * Track rotation state per combo (for round-robin strategy)
 * @type {Map<string, { index: number, consecutiveUseCount: number }>}
 */
const comboRotationState = boundedMap(MAX_COMBOS_TRACKED);

/**
 * Track smooth-WRR state per combo (for weighted strategy)
 * @type {Map<string, { currentWeights: Map<string, number>, stickyId: string|null, count: number }>}
 */
const comboWeightedState = boundedMap(MAX_COMBOS_TRACKED);

// Fastest strategy: rolling latency samples per combo, per member model.
const LATENCY_WINDOW = 20; // samples kept per member
const EXPLORE_RATE = 0.1; // chance to promote a non-leader so its numbers stay fresh
const FAILURE_PENALTY_MS = 10000; // a failed attempt counts as at least this slow
/** @type {Map<string, Map<string, number[]>>} */
const comboLatencyState = boundedMap(MAX_COMBOS_TRACKED);

// Trailing run of items after the last assistant/model turn = the current user
// turn. It may span several messages (e.g. text + image split across blocks),
// so we return all of them. History media (older turns) must not pin the combo
// to a vision model — those get stripped + placeholdered downstream instead.
function trailingUserItems(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return [];
  const isAssistant = (r) => r === "assistant" || r === "model";
  let i = arr.length - 1;
  while (i >= 0 && !isAssistant(arr[i]?.role)) i--;
  return arr.slice(i + 1);
}

// Detect which capabilities a request needs. Modalities (vision/pdf) are scanned
// only on the current user turn; "search" is request-wide (lives in tools).
// Returns a Set of: "vision" | "pdf" | "audioInput" | "videoInput".
export function detectRequiredCapabilities(body) {
  const required = new Set();
  if (!body || typeof body !== "object") return required;

  const addByMime = (mime) => {
    if (typeof mime !== "string") return;
    if (mime.startsWith("image/")) required.add("vision");
    else if (mime === "application/pdf") required.add("pdf");
    else if (mime.startsWith("audio/")) required.add("audioInput");
    else if (mime.startsWith("video/")) required.add("videoInput");
  };

  const scanBlock = (b) => {
    if (!b || typeof b !== "object") return;
    const t = b.type;
    if (t === "image_url" || t === "image" || t === "input_image") required.add("vision");
    if (t === "input_audio" || t === "audio_url" || t === "audio") required.add("audioInput");
    if (t === "input_video" || t === "video_url" || t === "video") required.add("videoInput");
    if (t === "file" || t === "document" || t === "input_file") {
      // Infer modality from embedded mime when available; fall back to pdf for generic files.
      let fmime = null;
      if (b.input_audio?.format) fmime = `audio/${b.input_audio.format}`;
      else if (b.file?.file_data) fmime = String(b.file.file_data).match(/^data:([^;,]+)/)?.[1];
      else if (b.source?.media_type) fmime = b.source.media_type;
      else if (b.source?.data) fmime = String(b.source.data).match(/^data:([^;,]+)/)?.[1];
      if (fmime) addByMime(fmime);
      else required.add("pdf");
    }
    // gemini parts: inlineData/fileData carry a mime
    addByMime(b.inlineData?.mimeType || b.fileData?.mimeType);
    // Media returned by a tool is nested (Claude tool_result.content[]), and
    // still needs a capable model (YAN-664).
    if (t === "tool_result" && Array.isArray(b.content)) for (const c of b.content) scanBlock(c);
  };

  const scanContent = (content) => {
    if (Array.isArray(content)) for (const b of content) scanBlock(b);
  };

  const scanMessage = (m) => {
    if (!m || typeof m !== "object") return;

    // Ollama / Hermes images array (strings or objects)
    if (Array.isArray(m.images) && m.images.length > 0) {
      required.add("vision");
    }

    // Vercel AI SDK / Hermes attachments / experimental_attachments
    const attachments = m.experimental_attachments || m.attachments;
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (!att) continue;
        const mime =
          att.contentType ||
          att.mediaType ||
          (typeof att.url === "string" && att.url.match(/^data:([^;,]+)/)?.[1]);
        if (mime) addByMime(mime);
        else if (att.url || att.data) required.add("vision");
      }
    }

    // Direct message-level modality properties
    if (m.image_url || m.image) required.add("vision");
    if (m.audio_url || m.audio) required.add("audioInput");

    // Scan array content blocks
    scanContent(m.content);

    // Scan string content for embedded data URIs
    if (typeof m.content === "string") {
      if (m.content.includes("data:image/")) required.add("vision");
      else if (m.content.includes("data:audio/")) required.add("audioInput");
      else if (m.content.includes("data:application/pdf")) required.add("pdf");
    }
  };

  // Modalities: current user turn only (trailing user run across each known shape).
  for (const m of trailingUserItems(body.messages)) scanMessage(m); // openai / claude / hermes / ollama
  for (const it of trailingUserItems(body.input)) {
    scanContent(it.content); // responses
    if (it?.type === "function_call_output") scanContent(it.output); // tool-returned media
  }
  const contents = body.contents || body.request?.contents; // gemini / antigravity
  for (const c of trailingUserItems(contents)) scanContent(c.parts);

  // search: temporarily disabled in auto-switch (feature not wired yet).

  return required;
}

function normalizeStickyLimit(stickyLimit) {
  const parsed = Number.parseInt(stickyLimit, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function rotateModelsFromIndex(models, currentIndex) {
  const rotatedModels = [...models];
  for (let i = 0; i < currentIndex; i++) {
    const moved = rotatedModels.shift();
    rotatedModels.push(moved);
  }
  return rotatedModels;
}

/**
 * Get rotated model list based on strategy
 * @param {string[]} models - Array of model strings
 * @param {string} comboName - Name of the combo
 * @param {string} strategy - "fallback" or "round-robin"
 * @param {number|string} [stickyLimit=1] - Requests per combo model before switching
 * @returns {string[]} Rotated models array
 */
export function getRotatedModels(models, comboName, strategy, stickyLimit = 1) {
  if (!models || models.length <= 1 || strategy !== "round-robin") {
    return models;
  }

  const rotationKey = comboName || "__default__";
  const normalizedStickyLimit = normalizeStickyLimit(stickyLimit);
  const existingState = comboRotationState.get(rotationKey);
  const state =
    typeof existingState === "number"
      ? { index: existingState, consecutiveUseCount: 0 }
      : existingState || { index: 0, consecutiveUseCount: 0 };

  const currentIndex = state.index % models.length;
  const rotatedModels = rotateModelsFromIndex(models, currentIndex);
  const nextUseCount = state.consecutiveUseCount + 1;

  if (nextUseCount >= normalizedStickyLimit) {
    comboRotationState.set(rotationKey, {
      index: (currentIndex + 1) % models.length,
      consecutiveUseCount: 0,
    });
  } else {
    comboRotationState.set(rotationKey, {
      index: currentIndex,
      consecutiveUseCount: nextUseCount,
    });
  }

  return rotatedModels;
}

/**
 * Get weighted model list via smooth WRR; head model picked, rest keep order
 * @param {string[]} models - Array of model strings
 * @param {string} comboName - Name of the combo
 * @param {Object<string, number>} [weights] - Per-model static weights (default 1)
 * @param {Function} [headroomFn] - Live headroom lookup: (model) => number
 * @param {number|string} [stickyLimit=1] - Requests per combo model before switching
 * @returns {string[]} Weighted models array
 */
export function getWeightedModels(models, comboName, weights, headroomFn, stickyLimit = 1) {
  if (!models || models.length <= 1) {
    return models;
  }

  const key = comboName || "__default__";
  const seen = new Set();
  const candidates = [];
  for (const m of models) {
    if (typeof m !== "string" || seen.has(m)) continue;
    seen.add(m);
    let headroom = 1;
    try {
      const h = headroomFn?.(m);
      if (Number.isFinite(h)) headroom = h;
    } catch {
      headroom = 1;
    }
    const weight = effectiveComboWeight(m, weights, headroom);
    if (weight > 0) candidates.push({ id: m, weight });
  }

  if (candidates.length === 0) {
    return models;
  }

  let state = comboWeightedState.get(key);
  if (!state) {
    state = { currentWeights: new Map(), stickyId: null, count: 0 };
  }

  const limit = normalizeStickyLimit(stickyLimit);
  let pick;
  const candidateIds = new Set(candidates.map((c) => c.id));
  if (candidateIds.has(state.stickyId) && state.count < limit) {
    pick = state.stickyId;
    state.count += 1;
  } else {
    const { id, currentWeights } = pickSmoothWeighted(candidates, state.currentWeights);
    if (id === null) {
      return models;
    }
    state = { currentWeights, stickyId: id, count: 1 };
    pick = id;
  }

  comboWeightedState.set(key, state);

  const result = [pick];
  let removed = false;
  for (const m of models) {
    if (!removed && m === pick) {
      removed = true;
      continue;
    }
    result.push(m);
  }
  return result;
}

/**
 * Record one latency sample for a combo member (fastest strategy).
 * @param {string} comboName
 * @param {string} model
 * @param {number} ms
 */
export function recordComboLatency(comboName, model, ms) {
  const key = comboName || "__default__";
  const perModel = comboLatencyState.get(key) || new Map();
  const samples = perModel.get(model) || [];
  samples.push(ms);
  if (samples.length > LATENCY_WINDOW) samples.splice(0, samples.length - LATENCY_WINDOW);
  perModel.set(model, samples);
  comboLatencyState.set(key, perModel);
}

function median(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Order models by lowest median latency (fastest strategy). Unmeasured members
 * go first in original order (cold-start exploration); measured ones follow by
 * ascending p50 (ties keep original order). When everyone is measured, with
 * probability EXPLORE_RATE one random non-leader is promoted to the front.
 * @param {string[]} models
 * @param {string} comboName
 * @param {() => number} [rng=Math.random] - injectable for tests
 * @returns {string[]} New array; input is never mutated
 */
export function getFastestModels(models, comboName, rng = Math.random) {
  if (!Array.isArray(models) || models.length <= 1) return models;
  const perModel = comboLatencyState.get(comboName || "__default__");
  const entries = models.map((m, i) => {
    const samples = perModel?.get(m);
    return { m, i, p: samples?.length ? median(samples) : null };
  });
  const cold = entries.filter((e) => e.p === null).map((e) => e.m);
  const warm = entries
    .filter((e) => e.p !== null)
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((e) => e.m);
  if (cold.length === 0 && warm.length >= 2 && rng() < EXPLORE_RATE) {
    const pick = 1 + Math.min(Math.floor(rng() * (warm.length - 1)), warm.length - 2);
    warm.unshift(...warm.splice(pick, 1));
  }
  return [...cold, ...warm];
}

/**
 * Reset in-memory rotation state when combo/settings change
 * @param {string} [comboName] - Combo name (rotation key) to reset; omit to clear all
 * @param {{ workspaceId?: string|null }} [scope] - With no `comboName`, clear only this
 *   workspace's rotation/weighted/latency state and pins (keys `${workspaceId}:…`);
 *   without a workspace id every workspace is reset.
 */
export function resetComboRotation(comboName, { workspaceId = null } = {}) {
  const states = [comboRotationState, comboWeightedState, comboLatencyState];
  if (comboName) {
    for (const state of states) state.delete(comboName);
    clearComboPins(comboName);
  } else if (workspaceId) {
    const prefix = `${workspaceId}:`;
    for (const state of states) {
      for (const key of [...state.keys()]) if (key.startsWith(prefix)) state.delete(key);
    }
    clearComboPins(undefined, { workspaceId });
  } else {
    for (const state of states) state.clear();
    clearComboPins();
  }
}

/**
 * Get combo models from combos data
 * @param {string} modelStr - Model string to check
 * @param {Array|Object} combosData - Array of combos or object with combos
 * @returns {string[]|null} Array of models or null if not a combo
 */
export function getComboModelsFromData(modelStr, combosData) {
  // Don't check if it's in provider/model format
  if (modelStr.includes("/")) return null;

  // Handle both array and object formats
  const combos = Array.isArray(combosData) ? combosData : combosData?.combos || [];

  const combo = combos.find((c) => c.name === modelStr);
  if (combo && combo.models && combo.models.length > 0) {
    return combo.models;
  }
  return null;
}

/** True when `models` is a valid combo member list (array of strings). */
export function isModelList(models) {
  return Array.isArray(models) && models.every((m) => typeof m === "string");
}

/**
 * Find a combo reference cycle that passes through `name` once `name` resolves to `models`.
 * Members without "/" that name another combo are edges (same rule as getComboModels).
 * @param {string} name - Combo being saved
 * @param {string[]} models - Its member models
 * @param {Array<{name:string, models?:string[]}>} combos - Other saved combos (exclude the one being saved)
 * @returns {string[]|null} Cycle path, e.g. ["a","b","a"], or null
 */
export function findComboCycle(name, models, combos) {
  const graph = new Map(combos.map((c) => [c.name, c.models || []]));
  graph.set(name, models || []);
  const seen = new Set();
  const walk = (node, path) => {
    for (const m of graph.get(node)) {
      if (m === name) return [...path, m];
      if (typeof m !== "string" || !graph.has(m) || seen.has(m)) continue;
      seen.add(m);
      const found = walk(m, [...path, m]);
      if (found) return found;
    }
    return null;
  };
  return walk(name, [name]);
}

/** Convert a Retry-After header value to an ISO timestamp. */
// Errors about the requested model rather than the request or the account:
// another combo member can serve the request (YAN-660).
const MODEL_SCOPED_ERROR_TEXT = [
  "not supported when using codex with a chatgpt account",
  "invalid_model",
  "invalid_model_id",
  "unknown model",
  "model not found",
  "model_not_found",
  "does not exist",
];

export function isModelScopedError(status, errorText) {
  if (status === 404 || status === 410) return true;
  if (status !== 400) return false;
  const text = String(errorText || "").toLowerCase();
  return (
    MODEL_SCOPED_ERROR_TEXT.some((t) => text.includes(t)) ||
    /model[^.]{0,80}not supported/.test(text)
  );
}

function retryAfterToIso(value) {
  if (!value) return null;
  const date = /^\d+$/.test(value) ? new Date(Date.now() + Number(value) * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Per-attempt latency feedback (YAN-764). handleComboChat hands one of these to
 * handleSingleModel as a trusted third argument; the streaming handler calls
 * registerStream() before returning a streamed Response so the sample is taken
 * at the first meaningful token (not at response headers) and at stream end
 * for failures. Samples are recorded at most once per attempt. A nested combo's
 * leaf attempt chains to its ancestors, so each combo level samples its own
 * member exactly once; failed inner attempts never register upward.
 * @param {number} startedAt
 * @param {(ms: number, failed: boolean) => void} record
 * @param {object|null} parent - ancestor attempt (nested combo)
 */
function createAttemptFeedback(startedAt, record, parent) {
  const attempt = {
    startedAt,
    registered: false,
    settled: false,
    // YAN-763 hedging: an outermost hedge race stores its per-attempt abort
    // controller signal here; nested attempts inherit it so a leaf core call
    // can cancel its upstream when the race loser is aborted. isHedged marks
    // raced attempts for the cancellation-aware failure paths.
    signal: parent?.signal ?? null,
    isHedged: parent?.isHedged === true,
    // YAN-2469: this level or an enclosing one serves a pinned conversation. A nested
    // combo must not add capacity-adapter models of its own then.
    sessionPinned: parent?.sessionPinned === true,
    pendingSamples: [],
    // YAN-1222: side effects (account pin writes) that must happen only when this
    // attempt's member actually served. See commitOnServe()/win().
    pendingCommits: [],
    won: false,
    deferRecord(fn) {
      if (attempt.signal?.aborted) return;
      if (parent?.isHedged) parent.deferRecord(fn);
      else if (attempt.isHedged && !attempt.accepted) attempt.pendingSamples.push(fn);
      else fn();
    },
    accept() {
      attempt.accepted = true;
      for (const fn of attempt.pendingSamples.splice(0)) {
        if (!attempt.signal?.aborted) fn();
      }
    },
    recordSample(ms, failed) {
      attempt.deferRecord(() => record(ms, failed));
    },
    /**
     * Run `fn` once this attempt served and (for nested/hedged attempts) every
     * enclosing level did too. Dropped when the attempt is cancelled or never
     * wins (a hedge loser, a member skipped after an empty stream).
     */
    commitOnServe(fn, release) {
      if (attempt.signal?.aborted || attempt.closed) return release?.();
      const pending = { fn, release };
      if (attempt.won) attempt.flushCommit(pending);
      else attempt.pendingCommits.push(pending);
    },
    flushCommit({ fn, release }) {
      if (attempt.signal?.aborted) return release?.();
      if (parent) {
        parent.commitOnServe(fn, release);
        return;
      }
      try {
        fn();
      } catch {
        release?.();
      }
    },
    /** This attempt's member was chosen to serve: release its queued commits. */
    win() {
      attempt.won = true;
      for (const pending of attempt.pendingCommits.splice(0)) attempt.flushCommit(pending);
    },
    close() {
      attempt.settled = true;
      attempt.closed = true;
      for (const pending of attempt.pendingCommits.splice(0)) pending.release?.();
    },
    /** @returns {((info: {firstTokenAt?: number|null, error?: any, cancelled?: boolean}) => void)|null} */
    registerStream() {
      if (attempt.settled) return null;
      attempt.registered = true;
      let parentSettle = null;
      try {
        parentSettle = parent?.registerStream?.() ?? null;
      } catch {
        parentSettle = null;
      }
      return (info) => {
        attempt.settle(info);
        // While the empty-stream probe reads, this level hasn't decided to
        // serve the member yet: hold the ancestor's sample until it does, and
        // drop it if the member is skipped (YAN-1023).
        if (attempt.probing) {
          attempt.heldParentSettle = () => parentSettle?.(info);
          return;
        }
        try {
          parentSettle?.(info);
        } catch {
          // feedback must never break streaming
        }
      };
    },
    settle(info) {
      if (attempt.settled) return;
      attempt.settled = true;
      try {
        if (!info || info.cancelled) return; // explicit downstream cancel: no sample
        // A hedged attempt whose race lost is cancelled work, not slowness:
        // aborting it can surface as a stream error first; never a sample.
        if (attempt.isHedged && attempt.signal?.aborted) return;
        if (info.error) {
          attempt.recordSample(Math.max(Date.now() - startedAt, 0), true);
          return;
        }
        const t = info.firstTokenAt;
        // No meaningful token (empty stream) or implausible clock: no sample.
        if (Number.isFinite(t) && t >= startedAt) attempt.recordSample(t - startedAt, false);
      } catch {
        // fail-open
      }
    },
  };
  return attempt;
}

/**
 * Handle combo chat with fallback
 * @param {Object} options
 * @param {Object} options.body - Request body
 * @param {string[]} options.models - Array of model strings to try
 * @param {Function} options.handleSingleModel - Function to handle single model: (body, modelStr) => Promise<Response>
 * @param {Object} options.log - Logger object
 * @param {string} [options.comboName] - Name of the combo (for round-robin tracking)
 * @param {string} [options.comboStrategy] - Strategy: "fallback", "round-robin", "fusion", or "weighted"
 * @param {number|string} [options.comboStickyLimit=1] - Requests per combo model before switching
 * @param {Object<string, number>} [options.comboWeights] - Per-model static weights (weighted strategy)
 * @param {Function} [options.headroomFn] - Live headroom lookup: (model) => number (weighted strategy)
 * @param {number} [options.hedgeDelayMs] - Fastest-only hedge backup (off when 0).
 *   After leader rank0 resolves for a hedged pair, if rank0 is still pending
 *   the race is: leader rank0 vs a delayed rank1 backup; the first valid
 *   response wins, the loser is aborted. Outermost fastest only.
 * @param {string|null} [options.conversationKey] - Conversation-stable key (resolveConversationKey); null ⇒ no pins
 * @param {boolean} [options.cacheAffinity=false] - Pin each conversation to the member that served it
 *   (round-robin/weighted/fastest only; off for probes). Pinned: no strategy advance, no hedging.
 *   A first turn writes a provisional pin before any await so a concurrent first turn of the same
 *   conversation converges on the same member; it is confirmed by the member that serves and
 *   removed when nothing served. Under a parentAttempt (nested combo) the confirm waits until
 *   every enclosing level served too, and is dropped with the provisional pin otherwise (YAN-1624),
 *   or when a bulk pin reset removed the entry in between (YAN-1676).
 * @param {string|null} [options.workspaceId=null] - Gateway workspace owning the pins (null = legacy)
 * @param {Iterable<string>} [options.pinExclude] - Capacity-adapter-added members; never pinned
 * @param {Iterable<string>} [options.pinBridge] - Capacity-adapter pool models (combo members or
 *   not) that may answer one pinned turn whose model cannot read the input; never pinned (YAN-2467).
 *   Only those made by the pinned model's vendor are used (YAN-2469)
 * @param {Function} [options.onFallback] - Awaited before trying the next model: ({ model, status }) => void
 * @param {Function} [options.onAttempt] - Attempt observer: (attempt) => void. Fail-open: any throw is swallowed.
 *   Called after each step resolves (success, fallback-eligible failure, or non-fallback failure).
 *   Normal traffic passes no observer, so routing behavior is unchanged.
 * @param {object} [options.parentAttempt] - Trusted ancestor attempt (YAN-764). Only
 *   handleSingleModelChat threads this when this combo is nested inside another
 *   combo's attempt: register/settle events propagate up so each combo level
 *   samples its own member exactly once. Never derived from the request body.
 * @returns {Promise<Response>}
 */
export async function handleComboChat({
  body,
  models,
  handleSingleModel,
  log,
  comboName,
  comboStrategy,
  comboStickyLimit = 1,
  comboWeights,
  hedgeDelayMs = COMBO_HEDGE_DELAY_DEFAULT_MS,
  clientSignal = null,
  headroomFn,
  autoSwitch = true,
  onFallback,
  onAttempt,
  parentAttempt = null,
  conversationKey = null,
  cacheAffinity = false,
  workspaceId = null,
  pinExclude = [],
  pinBridge = [],
}) {
  // Cache affinity: a valid pin skips the strategy call entirely (no state advance).
  const affinityKey = comboAffinityKey({
    cacheAffinity,
    conversationKey,
    comboStrategy,
    comboName,
    workspaceId,
    onAttempt,
  });
  const pin = validComboPin(affinityKey, models, { comboStrategy, comboWeights });
  const pinned = pin !== undefined;
  const pinExcludeSet = new Set(pinExclude);
  // Members a pinned turn may serve from and re-pin to (YAN-2467): the pinned model only.
  const lockedSet = pinned ? new Set(pinnedCandidates(models, pin, pinExcludeSet)) : null;
  let provisional;
  let repinned = false;
  // Drop the provisional first-turn pin unless a later turn replaced it.
  const dropProvisional = () => {
    if (provisional !== undefined && comboPins.version(affinityKey) === provisional) {
      comboPins.delete(affinityKey);
    }
  };
  // YAN-2479: a refusal seen after the stream was released (reasoning, then a
  // refusal) withdraws the pin this turn wrote, or cancels a deferred one.
  let pinWritten;
  let lateRefusal = false;
  const writePin = (model) => {
    if (!lateRefusal) pinWritten = comboPins.set(affinityKey, model);
  };
  const onLateRefusal =
    affinityKey && !pinned
      ? () => {
          lateRefusal = true;
          if (pinWritten !== undefined && comboPins.version(affinityKey) === pinWritten) {
            comboPins.delete(affinityKey);
          }
          // A deferred (nested) write is now cancelled, so the first-turn claim it
          // would have replaced must go too (version-guarded).
          dropProvisional();
        }
      : null;
  const repin = (model) => {
    // Capacity-adapter members are never pinned (spec §2): the old pin stays. Nor is
    // a member that only bridged a pinned turn (YAN-2467).
    if (!affinityKey || pinExcludeSet.has(model)) return;
    if (lockedSet && !lockedSet.has(model)) return;
    repinned = true;
    // YAN-1624: a nested combo serving says nothing about the outer level. Its pin
    // waits until every enclosing member wins; a hedge loser or a member the outer
    // empty-stream probe skips releases it (and its provisional pin) instead.
    if (!parentAttempt?.commitOnServe) {
      writePin(model);
      return;
    }
    // A deferred write must not replace a pin a later turn wrote meanwhile. A
    // missing entry only counts as "free" when no bulk reset (generation) ran
    // since serve; an entry that survived a reset untouched was not its target.
    const seen = comboPins.version(affinityKey);
    const seenGen = comboPins.generation();
    const commit = () => {
      const now = comboPins.version(affinityKey);
      if (now !== undefined ? now === seen : comboPins.generation() === seenGen) writePin(model);
    };
    parentAttempt.commitOnServe(commit, dropProvisional);
  };

  // Apply rotation strategy if enabled. A pinned turn tries only the pinned model
  // (YAN-2467): no other model, so a fallback never hands one model's turns to another.
  let rotatedModels = pinned
    ? [...lockedSet]
    : comboStrategy === "weighted"
      ? getWeightedModels(models, comboName, comboWeights, headroomFn, comboStickyLimit)
      : comboStrategy === "fastest"
        ? getFastestModels(models, comboName)
        : getRotatedModels(models, comboName, comboStrategy, comboStickyLimit);

  // Latency feedback for "fastest". Skipped for dry-run probes (onAttempt) so
  // they never skew live routing. Non-streamed: time to response; streamed: time to
  // first meaningful token (or a failure penalty), via the attempt feedback below.
  const recordLatency = (model, ms, failed) => {
    if (comboStrategy !== "fastest" || typeof onAttempt === "function") return;
    recordComboLatency(comboName, model, failed ? Math.max(ms, FAILURE_PENALTY_MS) : ms);
  };

  // Auto-switch: float models that satisfy the request's required capabilities to the front.
  if (autoSwitch) {
    const required = detectRequiredCapabilities(body);
    if (required.size > 0) {
      let reordered = reorderByCapabilities(rotatedModels, required);
      // Pinned: a capacity-adapter pool model (added for this request, already a combo
      // member, or outside the combo) may still bridge an input the pinned model cannot
      // read, only when it floats to the front. It is never pinned. It must come from the
      // pinned model's vendor, since it receives that model's turns (YAN-2469).
      if (pinned) {
        const adapters = [
          ...new Set([...models.filter((m) => pinExcludeSet.has(m)), ...pinBridge]),
        ].filter((m) => !lockedSet.has(m));
        const allowed = adapters.filter((m) => isSameModelVendor(pin, m));
        const bridge = (candidates) => {
          const ranked = reorderByCapabilities([...rotatedModels, ...candidates], required);
          return candidates.includes(ranked[0]) ? ranked : null;
        };
        const bridged = bridge(allowed);
        if (bridged) reordered = bridged;
        else if (bridge(adapters)) {
          log.info(
            "COMBO",
            `Conversation pinned to ${pin}: no capability adapter from the same model vendor`,
          );
        }
      }
      if (reordered[0] !== rotatedModels[0]) {
        log.info("COMBO", `auto-switch for [${[...required].join(",")}] → ${reordered[0]}`);
      }
      rotatedModels = reordered;
    }
  }

  // First turn: claim the leading member now, synchronously, so a concurrent first
  // turn of this conversation reads it as a pin instead of advancing the strategy.
  if (affinityKey && !pinned && !pinExcludeSet.has(rotatedModels[0])) {
    // Memory only: if the process stops before a member serves, it is not restored.
    provisional = comboPins.set(affinityKey, rotatedModels[0], { durable: false });
  }

  // Fastest hedging (per-combo, no global opt-in): after model filters/ranking,
  // only when fastest, outermost, >=2 members and an explicit delay is set.
  // Probes keep their sequential timeline.
  // ponytail: nested hedges disabled, max two raced branches; enable nested
  // hedging only with a request-wide fanout budget.
  const hedgeMs =
    comboStrategy === "fastest" &&
    (!parentAttempt || parentAttempt.serveOnly) &&
    !pinned &&
    typeof onAttempt !== "function" &&
    rotatedModels.length >= 2
      ? hedgeDelayMs
      : 0;
  try {
    if (Number.isInteger(hedgeMs) && hedgeMs > 0 && hedgeMs <= COMBO_HEDGE_DELAY_MAX_MS) {
      return await raceHedgedPair({
        body,
        models: rotatedModels,
        handleSingleModel,
        log,
        comboStrategy,
        onFallback,
        recordLatency,
        clientSignal,
        delayMs: hedgeMs,
        onServed: repin,
        onLateRefusal,
        parentAttempt,
      });
    }

    const agg = createAggregator();
    for (let i = 0; i < rotatedModels.length; i++) {
      const step = await runMember({
        body,
        modelStr: rotatedModels[i],
        index: i,
        total: rotatedModels.length,
        handleSingleModel,
        log,
        comboStrategy,
        onAttempt,
        onFallback,
        recordLatency,
        parentAttempt,
        trackServe: Boolean(conversationKey),
        // YAN-2468: an unpinned turn skips a member that refuses (another model may
        // answer); a pinned turn, or the last member, serves the refusal as is.
        refusalFallback: !pinned && i < rotatedModels.length - 1,
        onLateRefusal,
        sessionPinned: pinned,
      });
      // A refusal never takes the pin.
      if (step.outcome === "served" && !step.refused) repin(rotatedModels[i]);
      if (step.outcome !== "next") return step.response;
      agg.add(step);
    }
    if (pinned) {
      log.warn("COMBO", `Conversation pinned to ${pin}: not switching to another model`);
    }
    return agg.response(log);
  } finally {
    // Nothing confirmed (or queued) the provisional pin: drop it.
    if (!repinned) dropProvisional();
  }
}

function cancelledResponse() {
  return new Response(JSON.stringify({ error: { message: "Request aborted" } }), {
    status: 499,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Aggregates member failures exactly as the pre-YAN-763 loop tail did:
 * last error/status wins, Retry-After keeps the earliest date.
 */
function createAggregator() {
  let lastError = null;
  let lastStatus = null;
  let earliestRetryAfter = null;
  return {
    add(step) {
      if (step.outcome !== "next") return;
      lastError = step.lastError ?? lastError;
      lastStatus = step.lastStatus ?? lastStatus;
      if (
        step.retryAfter &&
        (!earliestRetryAfter || new Date(step.retryAfter) < new Date(earliestRetryAfter))
      ) {
        earliestRetryAfter = step.retryAfter;
      }
    },
    response(log) {
      // 503, not 406: providers are unavailable, the request is not invalid.
      const allDisabled = lastError?.toLowerCase().includes("no credentials");
      const status = allDisabled ? 503 : lastStatus || 503;
      const msg = lastError || "All combo models unavailable";
      if (earliestRetryAfter) {
        const retryHuman = formatRetryAfter(earliestRetryAfter);
        log.warn("COMBO", `All models failed | ${msg} (${retryHuman})`);
        return unavailableResponse(status, msg, earliestRetryAfter, retryHuman);
      }
      log.warn("COMBO", `All models failed | ${msg}`);
      // Keep the structured permission_error/code so callers don't retry a denial.
      if (isClientAttestationDenied(status, msg)) return errorResponse(status, msg);
      return new Response(JSON.stringify({ error: { message: msg } }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    },
  };
}

/**
 * One member attempt (the pre-YAN-763 loop body, extracted so the sequential
 * loop and the hedged race share one implementation).
 *
 * `signalCtrl` marks a raced attempt: its signal is stored on the attempt
 * (`attempt.signal`, `attempt.isHedged`) so leaf core calls can cancel the
 * upstream, the raced body is a structuredClone (savers mutate in place), and
 * an aborted race settles cancelled — no sample, no fallback hook.
 *
 * @returns {Promise<{outcome: "served"|"terminal"|"next"|"cancelled", response?: Response,
 *   lastError?: string|null, lastStatus?: number|null, retryAfter?: string|null}>}
 */
async function runMember({
  body,
  modelStr,
  index,
  total,
  handleSingleModel,
  log,
  comboStrategy,
  onAttempt,
  onFallback,
  recordLatency,
  parentAttempt = null,
  signalCtrl = null,
  cancelSignal = null,
  trackServe = false,
  refusalFallback = false,
  onLateRefusal = null,
  sessionPinned = false,
}) {
  log.info("COMBO", `Trying model ${index + 1}/${total}: ${modelStr}`);
  const attemptStartedAt = Date.now();
  const notifyAttempt = (info) => {
    if (typeof onAttempt !== "function") return;
    try {
      onAttempt(info);
    } catch {
      // observer must never alter routing
    }
  };

  // Hedged race loser already cancelled: no upstream work, no bookkeeping.
  if (signalCtrl?.signal.aborted || parentAttempt?.signal?.aborted || cancelSignal?.aborted)
    return { outcome: "cancelled", response: cancelledResponse() };

  // Live "fastest" sampling, a nested-combo ancestor, or a hedged race needs
  // stream feedback.
  const attempt =
    signalCtrl ||
    parentAttempt ||
    trackServe ||
    (comboStrategy === "fastest" && typeof onAttempt !== "function")
      ? createAttemptFeedback(
          attemptStartedAt,
          (ms, failed) => recordLatency(modelStr, ms, failed),
          parentAttempt,
        )
      : null;
  if (attempt)
    attempt.serveOnly =
      !signalCtrl && comboStrategy !== "fastest" && (!parentAttempt || parentAttempt.serveOnly);
  if (attempt && sessionPinned) attempt.sessionPinned = true;
  if (signalCtrl) {
    attempt.isHedged = true;
    attempt.signal = signalCtrl.signal;
  }
  if (cancelSignal && attempt) attempt.signal = cancelSignal;
  attempt?.signal?.addEventListener("abort", () => attempt.close(), { once: true });
  let served = false;
  let refused = false;
  // Raced requests mutate the body in place (RTK, prefetch, savers): clone.
  let detachAbort = () => {};
  try {
    const memberBody = signalCtrl ? structuredClone(body) : body;
    let result = attempt
      ? await handleSingleModel(memberBody, modelStr, attempt)
      : await handleSingleModel(memberBody, modelStr);

    const onAbortBody = () => {
      if (result.body && !result.body.locked) result.body.cancel("hedge loser").catch(() => {});
    };
    attempt?.signal?.addEventListener("abort", onAbortBody, { once: true });
    detachAbort = () => attempt?.signal?.removeEventListener("abort", onAbortBody);

    // Cancelled hedge loser: not an error, not a sample, not a fallback hop.
    if (attempt?.signal?.aborted) {
      attempt?.settle({ cancelled: true });
      result?.body?.cancel?.("hedge loser")?.catch?.(() => {});
      return { outcome: "cancelled", response: cancelledResponse() };
    }

    // 2xx SSE: peek at the head so a tokenless stream (role/usage/finish
    // only, [DONE], or an in-stream error before any token) falls through
    // to the next member instead of serving an empty response (YAN-1023).
    if (
      result.ok &&
      result.body &&
      /text\/event-stream|ndjson/i.test(result.headers?.get?.("content-type") || "")
    ) {
      if (attempt) attempt.probing = true;
      const probe = await probeStreamHead(result, {
        maxBytes: COMBO_STREAM_PROBE_MAX_BYTES,
        maxMs: COMBO_STREAM_PROBE_MAX_MS,
        signal: attempt?.signal,
        // A skippable member is held through reasoning so a refusal that follows
        // it is still caught (bounded by the probe caps).
        untilAnswer: refusalFallback,
      });
      if (attempt?.signal?.aborted) {
        attempt?.settle({ cancelled: true });
        (probe.response?.body ?? null)?.cancel?.("hedge loser")?.catch?.(() => {});
        return { outcome: "cancelled", response: cancelledResponse() };
      }
      // A refusal is served (flagged, never pinned) unless this member may be skipped.
      const servesRefusal = probe.outcome === "refused" && !refusalFallback;
      if (servesRefusal) refused = true;
      if (attempt) {
        attempt.probing = false;
        const held = attempt.heldParentSettle;
        attempt.heldParentSettle = null;
        if (probe.outcome === "release" || servesRefusal) {
          try {
            held?.();
          } catch {
            // feedback must never break streaming
          }
        }
      }
      if (probe.outcome === "release" || servesRefusal) {
        result =
          probe.outcome === "release" && probe.beforeAnswer && onLateRefusal
            ? watchForLateRefusal(probe.response, onLateRefusal)
            : probe.response;
      } else if (probe.outcome === "refused") {
        probe.response?.body?.cancel?.("refused")?.catch?.(() => {});
        attempt?.close();
        notifyAttempt({
          model: modelStr,
          status: result.status,
          latencyMs: Date.now() - attemptStartedAt,
          errorType: "refused",
          outcome: "skipped",
        });
        log.warn("COMBO", `Model ${modelStr} refused the request, trying next`);
        if (onFallback) {
          try {
            await onFallback({ model: modelStr, status: 403 });
          } catch {}
        }
        return {
          outcome: "next",
          attempt,
          lastError: `Refused by upstream provider: ${probe.refusal}`,
          lastStatus: 403,
        };
      } else {
        const errorType = probe.outcome === "empty" ? "empty-stream" : "stream-error";
        // One failure sample: settle() is a no-op if the drained stream
        // already settled the attempt; without an attempt, record directly.
        if (attempt) attempt.settle({ error: new Error(errorType) });
        else recordLatency(modelStr, Date.now() - attemptStartedAt, true);
        notifyAttempt({
          model: modelStr,
          status: result.status,
          latencyMs: Date.now() - attemptStartedAt,
          errorType,
          outcome: "skipped",
        });
        log.warn("COMBO", `Model ${modelStr} ${errorType}, trying next`);
        if (onFallback) {
          try {
            await onFallback({ model: modelStr, status: 502 });
          } catch {}
        }
        return {
          outcome: "next",
          attempt,
          lastError:
            probe.outcome === "empty" ? "empty streaming response" : probe.error || "stream error",
          lastStatus: 502,
        };
      }
    }

    // Success (2xx) - return response
    if (result.ok) {
      // A registered stream samples itself at first token / stream end.
      if (!attempt?.registered)
        attempt
          ? attempt.recordSample(Date.now() - attemptStartedAt, false)
          : recordLatency(modelStr, Date.now() - attemptStartedAt, false);
      notifyAttempt({
        model: modelStr,
        status: result.status,
        latencyMs: Date.now() - attemptStartedAt,
        errorType: null,
        outcome: "served",
      });
      log.info("COMBO", `Model ${modelStr} ${refused ? "served a refusal" : "succeeded"}`);
      served = true;
      // A raced attempt wins only through raceHedgedPair (the loser's commits drop).
      if (!signalCtrl) attempt?.win();
      return { outcome: "served", response: result, attempt, refused };
    }

    detachAbort();
    attempt?.close();

    // Extract error info from response
    let errorText = result.statusText || "";
    let errorCode = null;
    try {
      const errorBody = await result.clone().json();
      errorCode = errorBody?.error?.code ?? null;
      errorText = errorBody?.error?.message || errorBody?.error || errorBody?.message || errorText;
    } catch {
      // Ignore JSON parse errors
    }

    if (attempt?.signal?.aborted) {
      return { outcome: "cancelled", response: cancelledResponse() };
    }
    // Normalize error text to string (Worker-safe)
    if (typeof errorText !== "string") {
      try {
        errorText = JSON.stringify(errorText);
      } catch {
        errorText = String(errorText);
      }
    }

    // Check if should fallback to next model. Account locking stays with
    // checkFallbackError; a model-scoped 4xx (410 Gone, model not available on
    // this plan, unknown model id) also advances the combo, since the next
    // member may well succeed (YAN-660).
    // YAN-1041: pass the member's provider so billing classification is exact
    // (Anthropic credit wording / structured markers) — identical behavior for
    // every non-billing error.
    const memberProvider = providerOfModel(modelStr);
    const { shouldFallback, cooldownMs } = checkFallbackError(
      result.status,
      errorText,
      0,
      null,
      memberProvider,
    );

    if (!shouldFallback && !isModelScopedError(result.status, errorText)) {
      // No latency sample: a request-scoped error (bad body, context too long)
      // would fail the same on any member, so it says nothing about speed.
      notifyAttempt({
        model: modelStr,
        status: result.status,
        latencyMs: Date.now() - attemptStartedAt,
        errorType: classifyProbeError(result.status, errorText, memberProvider),
        outcome: "failed",
      });
      log.warn("COMBO", `Model ${modelStr} failed (no fallback)`, { status: result.status });
      return { outcome: "terminal", response: result, attempt };
    }

    // For transient errors (503/502/504), wait for cooldown before falling
    // through so a briefly-overloaded provider gets a chance to recover rather
    // than being skipped immediately (fixes: combo falls through on transient
    // 503). A hedged race already has the backup in flight: no wait.
    // YAN-1286: a 503 reauth_required answer is a user action away, not a
    // transient blip: advance immediately whatever the policy cooldown says.
    const reauthRequired = result.status === 503 && errorCode === "reauth_required";
    if (
      !signalCtrl &&
      !reauthRequired &&
      cooldownMs &&
      cooldownMs > 0 &&
      cooldownMs <= 5000 &&
      (result.status === 503 || result.status === 502 || result.status === 504)
    ) {
      log.info(
        "COMBO",
        `Model ${modelStr} transient ${result.status}, waiting ${cooldownMs}ms before next`,
      );
      await new Promise((r) => setTimeout(r, cooldownMs));
    }

    // Fallback to next model. The recorder is fail-open and off the hot
    // path: a throwing recorder must never corrupt lastError/lastStatus.
    attempt
      ? attempt.recordSample(Date.now() - attemptStartedAt, true)
      : recordLatency(modelStr, Date.now() - attemptStartedAt, true);
    notifyAttempt({
      model: modelStr,
      status: result.status,
      latencyMs: Date.now() - attemptStartedAt,
      errorType: classifyProbeError(result.status, errorText, memberProvider),
      outcome: "skipped",
    });
    log.warn("COMBO", `Model ${modelStr} failed, trying next`, { status: result.status });
    if (onFallback) {
      try {
        await onFallback({ model: modelStr, status: result.status });
      } catch {}
    }
    return {
      outcome: "next",
      attempt,
      lastError: errorText || String(result.status),
      lastStatus: result.status,
      retryAfter: retryAfterToIso(result.headers?.get?.("retry-after")) || null,
    };
  } catch (error) {
    detachAbort();
    // Catch unexpected exceptions to ensure fallback continues
    attempt?.close();
    if (attempt?.signal?.aborted) {
      attempt?.settle({ cancelled: true });
      return { outcome: "cancelled", response: cancelledResponse() };
    }
    // A client cancel is not the member's fault: don't penalize it.
    if (error?.name !== "AbortError")
      attempt
        ? attempt.recordSample(Date.now() - attemptStartedAt, true)
        : recordLatency(modelStr, Date.now() - attemptStartedAt, true);
    notifyAttempt({
      model: modelStr,
      status: null,
      latencyMs: Date.now() - attemptStartedAt,
      errorType: "exception",
      outcome: "skipped",
    });
    log.warn("COMBO", `Model ${modelStr} threw error, trying next`, { error: error.message });
    if (onFallback) {
      try {
        await onFallback({ model: modelStr, status: 500 });
      } catch {}
    }
    return { outcome: "next", attempt, lastError: error.message || String(error), lastStatus: 500 };
  } finally {
    if (!served) attempt?.close();
  }
}

/**
 * Fastest-strategy hedge race (YAN-763): rank0 starts immediately; rank1
 * starts after `delayMs` only while rank0 is still pending (or immediately
 * when rank0 fails before the timer). First valid response (probe-released
 * stream or 2xx) wins; the loser is aborted and its already-returned body
 * cancelled — never a latency sample, never a fallback hop. When both fail,
 * existing failure aggregation runs and the sequence continues at rank2.
 */
async function raceHedgedPair({
  body,
  models,
  handleSingleModel,
  log,
  comboStrategy,
  onFallback,
  recordLatency,
  clientSignal = null,
  delayMs,
  onServed,
  onLateRefusal = null,
  parentAttempt = null,
}) {
  log.info("COMBO", `Fastest hedge: ${models[0]} vs delayed ${models[1]} (${delayMs}ms)`);
  const slots = [0, 1].map(() => ({ ctrl: new AbortController(), result: null, started: false }));
  let timer;
  let check = () => {};
  let decided = false;
  let winner = -1;
  const cancelBody = (res) => {
    try {
      res?.body?.cancel?.("hedge loser")?.catch?.(() => {});
    } catch {
      // already locked/closed
    }
  };
  const onAbort = () => {
    for (const s of slots) s.ctrl.abort();
    check();
  };
  clientSignal?.addEventListener("abort", onAbort, { once: true });
  const runSlot = (i) => {
    const s = slots[i];
    if (s.started) return;
    s.started = true;
    runMember({
      body,
      modelStr: models[i],
      index: i,
      total: models.length,
      handleSingleModel,
      log,
      comboStrategy,
      onAttempt: null,
      onFallback,
      recordLatency,
      signalCtrl: s.ctrl,
      parentAttempt,
      onLateRefusal,
    })
      // A rejecting member must still settle its slot, or the race hangs.
      .catch((e) => ({
        outcome: "next",
        lastError: e?.message || String(e),
        lastStatus: 500,
      }))
      .then((r) => {
        s.result = r;
        // A loser that serves after the winner was chosen keeps no live body.
        if (decided && i !== winner) cancelBody(r.response);
        if (r.outcome === "next") r.attempt?.accept?.();
        if (i === 0 && r.outcome === "next" && !slots[1].started) {
          clearTimeout(timer);
          runSlot(1);
        }
        check();
      })
      .catch((e) => {
        s.result = { outcome: "next", lastError: e?.message || String(e), lastStatus: 500 };
        if (i === 0 && !slots[1].started && !decided) {
          clearTimeout(timer);
          runSlot(1);
        }
        check();
      });
  };
  winner = await new Promise((resolve) => {
    check = () => {
      if (clientSignal?.aborted) return resolve(-1);
      const [first, second] = [slots[0].result?.outcome, slots[1].result?.outcome];
      // Leader: served or request-scoped terminal wins at once (sequential semantics).
      if (first === "served" || first === "terminal") return resolve(0);
      if (second === "served") return resolve(1);
      // Backup terminal (e.g. a model-dependent 400) is held while the leader is
      // pending: the leader may still serve. It wins only once the leader failed.
      if (second === "terminal" && first === "next") return resolve(1);
      if (slots.every((s) => s.result)) resolve(-1);
    };
    if (clientSignal?.aborted) return onAbort();
    runSlot(0);
    timer = setTimeout(() => {
      if (!slots[0].result) runSlot(1);
    }, delayMs);
  });
  decided = true;
  clearTimeout(timer);
  clientSignal?.removeEventListener("abort", onAbort);
  if (winner >= 0) {
    const loser = slots[1 - winner];
    loser.ctrl.abort();
    slots[winner].result.attempt?.accept?.();
    if (slots[winner].result.outcome === "served") {
      slots[winner].result.attempt?.win();
      // A refusal never takes the pin (YAN-2479).
      if (!slots[winner].result.refused) onServed?.(models[winner]);
    }
    if (loser.result && loser.result.outcome !== "next") cancelBody(loser.result.response);
    return slots[winner].result.response;
  }

  // Both raced members failed (or the client disconnected mid-race).
  if (clientSignal?.aborted) return clientClosedResponse();

  const agg = createAggregator();
  agg.add(slots[0].result);
  agg.add(slots[1].result);
  // rank2+ are plain sequential members; client cancel is only a signal on
  // the attempt (no fake parent), checked before every member.
  for (let i = 2; i < models.length; i++) {
    if (clientSignal?.aborted) return clientClosedResponse();
    const step = await runMember({
      body,
      modelStr: models[i],
      index: i,
      total: models.length,
      handleSingleModel,
      log,
      comboStrategy,
      onAttempt: null,
      onFallback,
      recordLatency,
      parentAttempt,
      cancelSignal: clientSignal,
      onLateRefusal,
    });
    if (step.outcome === "served" && !step.refused) onServed?.(models[i]);
    if (step.outcome !== "next") return step.response;
    agg.add(step);
  }
  return agg.response(log);
}

function clientClosedResponse() {
  return new Response(JSON.stringify({ error: { message: "Client closed request" } }), {
    status: 499,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Extract assistant text from a non-stream completion across formats
 * (OpenAI chat, Claude messages, Gemini, OpenAI Responses). Returns "" if none.
 * Panel responses are already translated to the client format by chatCore, so the
 * leaf content→string step reuses the translator's own extractTextContent.
 */
function extractPanelText(json) {
  if (!json || typeof json !== "object") return "";

  // OpenAI chat completion
  const choice = json.choices?.[0];
  if (choice) {
    const msg = choice.message ?? choice.delta ?? {};
    const t = extractTextContent(msg.content);
    if (t.trim()) return t;
    if (typeof choice.text === "string" && choice.text.trim()) return choice.text;
  }

  // Claude messages (text blocks share OpenAI's {type:"text"} shape)
  const claudeText = extractTextContent(json.content);
  if (claudeText.trim()) return claudeText;

  // Gemini (parts carry .text without a type discriminator); thought parts are
  // reasoning, not answer text (YAN-1030).
  const parts = json.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const t = parts.map((p) => (p?.thought === true ? "" : p?.text || "")).join("");
    if (t.trim()) return t;
  }

  // OpenAI Responses API; reasoning items are not answer text (YAN-1030).
  if (Array.isArray(json.output)) {
    const t = json.output
      .flatMap((o) =>
        o?.type !== "reasoning" && Array.isArray(o?.content)
          ? o.content.map((c) => c?.text || "")
          : [],
      )
      .join("");
    if (t.trim()) return t;
  }

  return "";
}
// YAN-1030: a non-stream 2xx is an answer when it carries text OR any other
// usable output — a refusal, a tool call, audio/image media, or any
// non-text/reasoning output item. Only blank prose-plus-nothing is "empty".
function hasNonTextOutput(json) {
  const message = json?.choices?.[0]?.message;
  if (message?.tool_calls?.length > 0) return true;
  if (typeof message?.refusal === "string" && message.refusal.trim()) return true;
  // OpenAI chat audio / image output modalities.
  if (typeof message?.audio?.data === "string" && message.audio.data) return true;
  if (typeof message?.audio?.transcript === "string" && message.audio.transcript) return true;
  if (Array.isArray(message?.images) && message.images.length > 0) return true;

  // Claude: any block that is not text/thinking (tool_use, server_tool_use, image, …).
  if (
    Array.isArray(json?.content) &&
    json.content.some(
      (block) =>
        block &&
        block.type !== "text" &&
        block.type !== "thinking" &&
        block.type !== "redacted_thinking",
    )
  )
    return true;

  // Gemini: a part carrying a call or binary payload (inlineData, fileData, …).
  if (
    json?.candidates?.[0]?.content?.parts?.some?.(
      (part) => part?.functionCall || part?.inlineData || part?.executableCode || part?.fileData,
    )
  )
    return true;

  // Responses API: any output item that is not a plain message/reasoning carries
  // output (function_call, image_generation_call, computer_call, mcp_call, …);
  // message items count via refusal content.
  return (
    json?.output?.some?.(
      (item) =>
        (item && item.type !== "message" && item.type !== "reasoning") ||
        item?.content?.some?.((content) => content?.type === "refusal" && content.refusal?.trim()),
    ) || false
  );
}
// YAN-1030: a blank 2xx answer is not servable. Probe streams for replay;
// inspect a JSON clone so the original body remains untouched. Unknown JSON
// shapes and parse failures fail open. Non-2xx answers pass through as-is
// (`empty: false`): callers still check `response.ok` before committing pins.
// Trade-off: the stream probe releases on the first meaningful token, reasoning
// included (same as runMember), so a reasoning model's first byte is never held
// back. A reasoning-only judge stream is therefore served; YAN-1031 records it.
async function checkServedAnswer(res, { signal = null } = {}) {
  if (!res?.ok || !res.body) return { empty: false, response: res };
  const contentType = res.headers?.get?.("content-type") || "";
  if (/text\/event-stream|ndjson/i.test(contentType)) {
    const probe = await probeStreamHead(res, {
      maxBytes: COMBO_STREAM_PROBE_MAX_BYTES,
      maxMs: COMBO_STREAM_PROBE_MAX_MS,
      signal,
    });
    // A refusal is an answer here: it is served as before (YAN-2468 only skips
    // refusing members of an unpinned combo turn).
    return probe.outcome === "release" || probe.outcome === "refused"
      ? { empty: false, response: probe.response }
      : { empty: true, response: null };
  }
  try {
    const json = await res.clone().json();
    const empty = !extractPanelText(json) && !hasNonTextOutput(json);
    return { empty, response: empty ? null : res };
  } catch {
    return { empty: false, response: res };
  }
}

/**
 * Append a synthesized user turn to whichever message array the request format uses.
 * Preserves the original conversation + system prompt so the judge has full context.
 */
function appendUserTurn(body, text) {
  const next = { ...body };
  if (Array.isArray(body.messages)) {
    next.messages = [...body.messages, { role: "user", content: text }];
  } else if (Array.isArray(body.input)) {
    next.input = [...body.input, { role: "user", content: text }];
  } else if (typeof body.input === "string") {
    // Responses shorthand: translator ignores messages when input is set, so keep it in input.
    next.input = [
      ...(body.input.trim() ? [{ role: "user", content: body.input }] : []),
      { role: "user", content: text },
    ];
  } else if (Array.isArray(body.contents)) {
    next.contents = [...body.contents, { role: "user", parts: [{ text }] }];
  } else {
    next.messages = [{ role: "user", content: text }];
  }
  return next;
}

/**
 * Build the judge directive. Per OpenRouter's Fusion design, the judge does NOT
 * merge — it analyzes (consensus / contradictions / partial coverage / unique
 * insights / blind spots) then writes one answer grounded in that analysis.
 * ~3/4 of fusion's quality lift comes from this synthesis step.
 *
 * Sources are anonymized ("Source N") so the judge weighs substance, not the
 * reputation of a model brand.
 */
function buildJudgePrompt(answers) {
  const panel = answers.map((a, i) => `[Source ${i + 1}]\n${a.text}`).join("\n\n");

  return [
    `You are the JUDGE in a model-fusion panel. ${answers.length} expert models independently answered the user's most recent request. Their responses are below, anonymized by source.`,
    "",
    "Do NOT mention that multiple models were used, and do NOT refer to the sources. Produce ONE authoritative final answer addressed directly to the user.",
    "",
    "First, internally analyze the panel along these dimensions: consensus (points most sources agree on — treat as higher-confidence), contradictions (where they disagree — resolve with your own judgment), partial coverage, unique insights only one source surfaced, and blind spots every source missed. Then write the best possible final answer grounded in that analysis — more complete and correct than any single response, with no filler.",
    "",
    "=== PANEL RESPONSES ===",
    panel,
    "=== END PANEL RESPONSES ===",
    "",
    "Now write the final answer to the user's original request.",
  ].join("\n");
}

// Fusion tuning. Overridable per-combo via settings.comboStrategies[name].
const FUSION_DEFAULTS = {
  minPanel: 2, // answers needed before stragglers get a grace window
  stragglerGraceMs: 8000, // wait this long for laggards once quorum is reached
  panelHardTimeoutMs: 90000, // absolute cap so one hung model can't stall forever
};

// Resolve a Response (or {__error}) within ms; the loser keeps running but is ignored.
function withTimeout(promise, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ __timeout: true }), ms);
    Promise.resolve(promise)
      .then((v) => {
        clearTimeout(t);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(t);
        resolve({ __error: e });
      });
  });
}

/**
 * Collect panel responses with quorum-grace: as soon as `minPanel` calls succeed,
 * start a short grace timer for the rest, then proceed with whatever arrived. This
 * caps the straggler penalty (the slowest model otherwise dominates wall time) while
 * still preferring a full panel when everyone is fast. Bounded by a hard timeout.
 * Returns a sparse array aligned to `calls` (undefined = not yet / dropped).
 */
function collectPanel(calls, { minPanel, stragglerGraceMs, panelHardTimeoutMs }) {
  return new Promise((resolve) => {
    const out = new Array(calls.length);
    let settled = 0;
    let ok = 0;
    let finished = false;
    let graceTimer = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(hardTimer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve(out);
    };
    const hardTimer = setTimeout(finish, panelHardTimeoutMs);
    calls.forEach((p, i) => {
      Promise.resolve(p)
        .then((v) => {
          out[i] = v;
        })
        .catch((e) => {
          out[i] = { __error: e };
        })
        .finally(() => {
          settled++;
          if (out[i] && out[i].ok) ok++;
          if (settled === calls.length) return finish();
          if (ok >= minPanel && !graceTimer) graceTimer = setTimeout(finish, stragglerGraceMs);
        });
    });
  });
}

// ponytail: keep classifyProbeError here until a shared error-type
// taxonomy exists; upgrade to import from accountFallback.js then.
/** Classify a failed probe step into a short error type for the timeline. */
export function classifyProbeError(status, errorText, provider = null) {
  const text = typeof errorText === "string" ? errorText.toLowerCase() : "";
  if (status === 429 || text.includes("rate limit") || text.includes("429")) return "rate limited";
  if (status === 401 || status === 403 || text.includes("auth") || text.includes("unauthorized"))
    return "auth error";
  if (status === 408 || text.includes("timeout")) return "timeout";
  if (status >= 500) return "upstream error";
  if (status === 404 || text.includes("no active credentials")) return "unavailable";
  // YAN-1041: billing exhaustion shows up as a 4xx that is none of the above
  // (Anthropic 400 credit text / structured [code=...] markers carried by the
  // member's error message) — tag it so metrics distinguish credit exhaustion.
  if (isBillingExhausted(status, text, provider)) return "billing";
  return `error ${status ?? "unknown"}`;
}

/** Provider id of a combo member string ("provider/model"), or null. */
function providerOfModel(modelStr) {
  if (typeof modelStr !== "string" || !modelStr.includes("/")) return null;
  const head = modelStr.slice(0, modelStr.indexOf("/"));
  if (!head) return null;
  // Alias head (e.g. "cc/") resolves through the registry alias map; ids and
  // openai-compatible-* node ids pass through unchanged.
  const aliasEntry = Object.entries(PROVIDER_ID_TO_ALIAS).find(([, alias]) => alias === head);
  return aliasEntry ? aliasEntry[0] : head;
}

/**
 * Handle a fusion combo: fan the prompt out to every panel model in parallel,
 * then a judge model synthesizes one final answer from all panel responses.
 *
 * Panel calls are forced non-streaming with tools stripped (the judge needs
 * complete prose to synthesize). The judge call keeps the client's original
 * stream flag + tools, so streaming and downstream tool use still work.
 *
 * Speed: quorum-grace collection caps the straggler penalty. Quality: the judge
 * runs the consensus/contradiction/blind-spot analysis before writing.
 *
 * Empty 2xx judge/direct answers fall back once or become a 502 (YAN-1030).
 * Degrades gracefully: 0 panel answers -> 503, exactly 1 -> return it directly.
 *
 * @param {Object} options
 * @param {Object} options.body - Request body (client format)
 * @param {string[]} options.models - Panel model strings
 * @param {Function} options.handleSingleModel - (body, modelStr) => Promise<Response>
 * @param {Object} options.log - Logger
 * @param {string} [options.comboName] - Combo name (logging)
 * @param {string} [options.judgeModel] - Judge model; falls back to panel[0]
 * @param {Object} [options.tuning] - Override FUSION_DEFAULTS (minPanel, grace, timeout)
 * @param {AbortSignal|null} [options.clientSignal] - The incoming request's signal. Served calls probe
 *   with `parentAttempt?.signal ?? clientSignal`; a client that left mid-check gets a 499 and no
 *   fallback call (YAN-1030).
 * @param {object} [options.parentAttempt] - Trusted ancestor attempt (see handleComboChat); forwarded to
 *   served calls (judge / direct answer). Each panel call gets its own serve-only scope under it:
 *   the panel's pins (nested combo, account) commit only when a 2xx judge answer used that panel's
 *   answer and every enclosing level served, and are released otherwise (YAN-1673).
 * @param {Function} [options.onAttempt] - Fail-open attempt observer, called once per panel/judge
 *   call with { model, status, latencyMs, errorType, outcome, role }. Absent for normal traffic.
 * @returns {Promise<Response>}
 */
export async function handleFusionChat({
  body,
  models,
  handleSingleModel: rawHandleSingleModel,
  log,
  comboName,
  judgeModel,
  tuning,
  onAttempt,
  parentAttempt = null,
  clientSignal = null,
}) {
  // Observer: records each leaf call, never alters its result.
  const observe = (model, role, startedAt, info) => {
    if (typeof onAttempt !== "function") return;
    try {
      onAttempt({ model, role, latencyMs: Date.now() - startedAt, ...info });
    } catch {
      // observer must never break routing
    }
  };
  const handleSingleModel =
    typeof onAttempt === "function"
      ? async (b, m, isPanel, attempt, role = "judge") => {
          const startedAt = Date.now();
          if (isPanel) role = "panel";
          try {
            // Panels are forced non-streaming and carry their own pin scope;
            // served calls (judge / direct answer) carry a per-call scope.
            const res = await rawHandleSingleModel(b, m, isPanel, attempt);
            // YAN-1030: a served call's 2xx is reported by serveServedCall after
            // the emptiness check ("served" vs "skipped"/"empty"), not here.
            if (!isPanel && res?.ok) return res;
            let errorText = "";
            try {
              const errJson = await res?.clone().json();
              errorText =
                errJson?.error?.message ||
                errJson?.error ||
                errJson?.message ||
                res?.statusText ||
                "";
            } catch {
              errorText = res?.statusText || "";
            }
            observe(m, role, startedAt, {
              status: res?.status ?? null,
              errorType: res?.ok ? null : classifyProbeError(res?.status, errorText),
              outcome: res?.ok ? "answered" : "skipped",
            });
            return res;
          } catch (error) {
            observe(m, role, startedAt, {
              status: null,
              errorType: "exception",
              outcome: "skipped",
            });
            throw error;
          }
        }
      : rawHandleSingleModel;
  const panel = Array.isArray(models) ? models.filter(Boolean) : [];
  if (panel.length === 0) {
    return new Response(JSON.stringify({ error: { message: "Fusion combo has no models" } }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  /**
   * One served call (single-model direct, single survivor, judge, fallback) inside
   * a served scope (YAN-1030): its account/combo pins and its stream's latency
   * feedback reach the ancestor only once the answer is accepted and ok; a rejected
   * empty answer releases its pins and leaves no failure/cancelled sample on the
   * parent (which would block the fallback's own registration). The observer also
   * hears "served" only for accepted answers, "skipped"/"empty" otherwise.
   */
  const serveServedCall = async (callBody, model, role) => {
    const scope = createServedScope(parentAttempt);
    const startedAt = Date.now();
    // Nested fusion inherits the attempt signal; top-level fusion only has the
    // client's request signal (YAN-1030).
    const signal = parentAttempt?.signal ?? clientSignal;
    let raw;
    let checked;
    try {
      raw = await handleSingleModel(callBody, model, undefined, scope, role);
    } catch (error) {
      // The observer wrapper already reported the exception.
      scope.close();
      throw error;
    }
    try {
      checked = await checkServedAnswer(raw, { signal });
    } catch (error) {
      scope.close();
      if (raw?.ok) {
        observe(model, role, startedAt, {
          status: raw.status ?? null,
          errorType: "exception",
          outcome: "skipped",
        });
      }
      throw error;
    }
    // Non-2xx calls were already reported by the observer wrapper.
    if (raw?.ok) {
      observe(model, role, startedAt, {
        status: raw.status ?? null,
        errorType: checked.empty ? "empty" : null,
        outcome: checked.empty ? "skipped" : "served",
      });
    }
    // Client gone mid-check: hand back what we have, no fallback call.
    if (signal?.aborted) {
      scope.close();
      return { aborted: true, response: checked.response ?? clientClosedResponse() };
    }
    if (checked.empty) {
      scope.close();
      return { empty: true, response: null };
    }
    if (checked.response?.ok) scope.win();
    else scope.close();
    return { empty: false, response: checked.response };
  };

  // A single-model fusion has nothing to fuse — just answer directly.
  if (panel.length === 1) {
    const direct = await serveServedCall(body, panel[0], "judge");
    if (direct.aborted) return direct.response;
    if (!direct.empty) return direct.response;
    log.warn("FUSION", `Model ${panel[0]} returned an empty response`);
    return new Response(JSON.stringify({ error: { message: "Fusion answer was empty" } }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }

  const cfg = { ...FUSION_DEFAULTS, ...(tuning || {}) };
  const minPanel = Math.min(Math.max(2, cfg.minPanel), panel.length);
  const judge = judgeModel && judgeModel.trim() ? judgeModel.trim() : panel[0];
  log.info(
    "FUSION",
    `Combo "${comboName}" | panel=${panel.length} [${panel.join(", ")}] | judge=${judge} | quorum=${minPanel}`,
  );

  // 1. Fan out to the panel in parallel: non-streaming, tools stripped (we want prose).
  const { tools, tool_choice, stream_options, ...rest } = body;
  // Fusion runs panel models non-streaming; drop stream_options too, or providers
  // like DeepSeek reject it with "stream_options should be set along with stream = true".
  // See issue #3024.
  const panelBody = { ...rest, stream: false };

  // Flatten tool turns to prose so panel models keep context without emitting tool_calls.
  if (Array.isArray(panelBody.messages)) {
    panelBody.messages = flattenToolHistory(panelBody.messages);
  } else if (Array.isArray(panelBody.input)) {
    panelBody.input = flattenToolHistory(panelBody.input);
  }

  // Panel pins wait in a per-panel scope until the fusion knows which answers it served.
  const scopes = panel.map(() => createPanelScope(parentAttempt));
  let usedPanels = [];
  try {
    const t0 = Date.now();
    const calls = panel.map((m, i) =>
      withTimeout(handleSingleModel(panelBody, m, true, scopes[i]), cfg.panelHardTimeoutMs),
    );
    const settled = await collectPanel(calls, { ...cfg, minPanel });
    log.info("FUSION", `fan-out collected in ${Date.now() - t0}ms`);

    // 2. Collect successful answers.
    const answers = [];
    for (let i = 0; i < settled.length; i++) {
      const res = settled[i];
      const model = panel[i];
      if (!res) {
        log.warn("FUSION", `Panel ${model} dropped (straggler/timeout)`);
        continue;
      }
      if (res.__timeout) {
        log.warn("FUSION", `Panel ${model} timed out`);
        continue;
      }
      if (res.__error) {
        log.warn("FUSION", `Panel ${model} threw`, {
          error: res.__error?.message || String(res.__error),
        });
        continue;
      }
      if (!res.ok) {
        log.warn("FUSION", `Panel ${model} failed`, { status: res.status });
        continue;
      }
      try {
        const json = await res.clone().json();
        const text = extractPanelText(json);
        if (text) {
          answers.push({ model, text, index: i });
          log.info("FUSION", `Panel ${model} ok (${text.length} chars)`);
        } else {
          log.warn("FUSION", `Panel ${model} returned empty content`);
        }
      } catch (e) {
        log.warn("FUSION", `Panel ${model} unparseable`, { error: e.message || String(e) });
      }
    }

    // 3. Degrade gracefully when the panel is too thin to fuse.
    if (answers.length === 0) {
      log.warn("FUSION", "All panel models failed");
      return new Response(
        JSON.stringify({ error: { message: "All fusion panel models failed" } }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }
    if (answers.length === 1) {
      // The direct answer is a new served call that pins for itself. Await it so the
      // panel's provisional pins stay visible while it picks a member/account: it
      // re-asks the member and account that just answered, then its own pins win.
      log.info("FUSION", `Only ${answers[0].model} succeeded — answering directly (no fusion)`);
      const direct = await serveServedCall(body, answers[0].model, "judge");
      if (direct.aborted) return direct.response;
      if (!direct.empty) return direct.response;
      log.warn("FUSION", `Model ${answers[0].model} returned an empty response`);
      return new Response(JSON.stringify({ error: { message: "Fusion answer was empty" } }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 4. Judge analyzes + writes one final answer (streams to client if requested).
    const judgeBody = appendUserTurn(body, buildJudgePrompt(answers));
    log.info("FUSION", `Judging ${answers.length} answers with ${judge}`);
    const judged = await serveServedCall(judgeBody, judge, "judge");
    if (judged.aborted) return judged.response;
    if (!judged.empty) {
      if (judged.response?.ok) usedPanels = answers.map((a) => a.index);
      return judged.response;
    }

    // Empty judge: retry the original request once against the first source.
    log.warn("FUSION", `Judge ${judge} returned an empty response; trying ${answers[0].model}`);
    // chatCore mutates the request body in place (RTK, systemInject), so the
    // fallback gets its own clone — like raced members in runMember (YAN-1030).
    let fallbackBody = body;
    try {
      fallbackBody = structuredClone(body);
    } catch {
      // not cloneable: reuse the original body
    }
    const fallback = await serveServedCall(fallbackBody, answers[0].model, "fallback");
    if (fallback.aborted) return fallback.response;
    if (!fallback.empty) {
      if (fallback.response?.ok) usedPanels = [answers[0].index];
      return fallback.response;
    }
    return new Response(
      JSON.stringify({
        error: { message: "Fusion judge and fallback returned an empty response" },
      }),
      { status: 502, headers: { "Content-Type": "application/json" } },
    );
  } finally {
    // Panels whose answer the served response used confirm their pins (through every
    // enclosing level); failed, straggling or unused panels release them.
    const used = new Set(usedPanels);
    for (let i = 0; i < scopes.length; i++) {
      if (used.has(i)) scopes[i].win();
      else scopes[i].close();
    }
  }
}

/**
 * Pin scope for one fusion panel call (YAN-1673): a serve-only child attempt whose
 * only job is to hold commitOnServe() writes until the fusion decides. No abort
 * signal, no hedging, no latency samples: panel calls behave as before otherwise.
 * @param {object|null} parentAttempt
 */
function createPanelScope(parentAttempt) {
  const scope = createAttemptFeedback(Date.now(), () => {}, parentAttempt);
  scope.signal = null;
  scope.isHedged = false;
  scope.serveOnly = true;
  scope.registerStream = () => null;
  return scope;
}

/**
 * Scope for one served fusion call (judge / fallback / direct answer, YAN-1030).
 * Pins wait like a panel scope's. The stream's latency feedback is buffered and
 * forwarded to the enclosing attempt only on win(): the stream registers while the
 * response is built, before the emptiness check, so a rejected answer must neither
 * record a failure/cancelled sample on the parent nor take its single registration
 * slot away from the accepted fallback. close() drops the buffered feedback.
 * @param {object|null} parentAttempt
 */
function createServedScope(parentAttempt) {
  const scope = createPanelScope(parentAttempt);
  // Served calls still see the client abort (chat.js 499 path), as when they
  // received the ancestor attempt directly; panel scopes never carried a signal.
  scope.signal = parentAttempt?.signal ?? null;
  // Inherit the parent's no-nested-hedge rule (panel scopes stay serve-only).
  scope.serveOnly = parentAttempt ? parentAttempt.serveOnly !== false : true;
  let accepted = false;
  let registered = false;
  let held = null;
  let parentSettle = null;
  const forward = (info) => {
    try {
      parentSettle?.(info);
    } catch {
      // feedback must never break streaming
    }
  };
  scope.registerStream = () => {
    if (scope.closed || !parentAttempt?.registerStream) return null;
    registered = true;
    return (info) => {
      if (accepted) forward(info);
      else if (!held && !scope.closed) held = { info };
    };
  };
  const baseWin = scope.win;
  scope.win = () => {
    baseWin();
    accepted = true;
    if (!registered) return;
    try {
      parentSettle = parentAttempt.registerStream() ?? null;
    } catch {
      parentSettle = null;
    }
    if (held) forward(held.info);
    held = null;
  };
  return scope;
}
