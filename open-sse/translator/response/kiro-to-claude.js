/**
 * Kiro → Claude Response Translator (DIRECT route, no OpenAI pivot)
 *
 * IMPORTANT: This translator does NOT receive raw Kiro AWS-EventStream frames.
 * KiroExecutor.transformEventStreamToSSE() (open-sse/executors/kiro.js) already
 * parses the binary EventStream and emits OpenAI-shaped
 * `chat.completion.chunk` objects. So the chunks arriving here are OpenAI
 * streaming chunks, and the OpenAI → Claude logic in openai-to-claude.js does
 * the work (reasoning_content → thinking blocks, tool_calls → tool_use blocks,
 * usage → message_delta). Only the Kiro-specific rules live here.
 *
 * Registered on the direct route by ../index.js; reached only when source
 * format is Claude and target is Kiro.
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { translateOpenAIChunkToClaude } from "./openai-to-claude.js";

// Kiro's prompt_tokens is the input count as-is (no cache subtraction). Claude
// clients read cache_read/cache_creation to price a turn and to size their
// prompt cache. Both spellings are accepted because the Kiro executor emits the
// flat Chat shape and passthrough responses use the nested details form.
function kiroUsageToClaude(usage) {
  const result = {
    input_tokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
    output_tokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
  };
  const cacheRead = usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens;
  const cacheCreation =
    usage.cache_creation_input_tokens ?? usage.prompt_tokens_details?.cache_creation_tokens;
  if (typeof cacheRead === "number") result.cache_read_input_tokens = cacheRead;
  if (typeof cacheCreation === "number") result.cache_creation_input_tokens = cacheCreation;
  return result;
}

// Kiro only accepts sanitized tool names; the request translator leaves the
// reverse map on the stream state so calls come back under the client's names.
function restoreToolName(state, name) {
  const raw = name || "";
  const map = state?.toolNameMap || state?._toolNameMap;
  return map && typeof map.get === "function" && map.has(raw) ? map.get(raw) : raw;
}

const KIRO_HOOKS = {
  usageToClaude: kiroUsageToClaude,
  toolName: restoreToolName,
  modelFallback: "kiro",
};

/**
 * Convert one OpenAI-format chunk (from KiroExecutor) into Claude SSE events.
 * Returns an array of Claude events, or null when the chunk yields nothing.
 */
export function kiroToClaudeResponse(chunk, state) {
  // KiroExecutor emits chat.completion.chunk objects; tolerate string chunks
  // by attempting a parse (defensive — the direct path is always objects).
  let data = chunk;
  if (typeof chunk === "string") {
    const trimmed = chunk.trim();
    if (!trimmed || trimmed === "[DONE]") return null;
    try {
      data = JSON.parse(trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed);
    } catch {
      return null;
    }
  }
  return translateOpenAIChunkToClaude(data, state, KIRO_HOOKS);
}

register(FORMATS.KIRO, FORMATS.CLAUDE, null, kiroToClaudeResponse);
