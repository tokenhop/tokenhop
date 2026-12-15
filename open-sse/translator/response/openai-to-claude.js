import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { ROLE, CLAUDE_BLOCK, MODEL_FALLBACK } from "../schema/index.js";
import { claudeStopFromOpenAI } from "../concerns/finishReason.js";
import { extractReasoningText } from "../concerns/reasoning.js";

// Legacy "proxy_" prefix used by older request translators. Response strips it
// defensively so tool names from such turns resolve back (e.g. proxy_Read → Read
// for arg sanitization). Current request translator emits no prefix ("") — strip
// is then a no-op. Kept intentionally; do NOT couple to request's empty prefix.
const CLAUDE_OAUTH_TOOL_PREFIX = "proxy_";

// Sanitize tool call arguments to fix bad params from non-Anthropic models
function sanitizeToolArgs(toolName, argsJson) {
  try {
    const args = JSON.parse(argsJson);
    const name = toolName.startsWith(CLAUDE_OAUTH_TOOL_PREFIX)
      ? toolName.slice(CLAUDE_OAUTH_TOOL_PREFIX.length)
      : toolName;
    if (name === "Read") sanitizeReadArgs(args);
    return JSON.stringify(args);
  } catch {
    return argsJson;
  }
}

function sanitizeReadArgs(args) {
  if (typeof args.limit === "string" && /^\d+$/.test(args.limit)) args.limit = Number(args.limit);
  if (typeof args.offset === "string" && /^-?\d+$/.test(args.offset))
    args.offset = Number(args.offset);

  if (typeof args.limit === "number") {
    if (args.limit > 2000) args.limit = 2000;
    if (args.limit < 1) delete args.limit;
  }
  if (typeof args.offset === "number" && args.offset < 0) args.offset = 0;

  if ("pages" in args && !isValidPdfPagesArg(args.file_path, args.pages)) {
    delete args.pages;
  }
}

function isValidPdfPagesArg(filePath, pages) {
  return (
    typeof filePath === "string" &&
    filePath.toLowerCase().endsWith(".pdf") &&
    typeof pages === "string" &&
    /^\d+(?:-\d+)?$/.test(pages)
  );
}

// Helper: stop thinking block if started
function stopThinkingBlock(state, results) {
  if (!state.thinkingBlockStarted) return;
  results.push({
    type: "content_block_stop",
    index: state.thinkingBlockIndex,
  });
  state.thinkingBlockStarted = false;
}

// Helper: stop text block if started
function stopTextBlock(state, results) {
  if (!state.textBlockStarted || state.textBlockClosed) return;
  state.textBlockClosed = true;
  results.push({
    type: "content_block_stop",
    index: state.textBlockIndex,
  });
  state.textBlockStarted = false;
}

// OpenAI usage → Claude usage. OpenAI's prompt_tokens includes every
// prompt-side token, so cache reads/writes are subtracted from input_tokens.
// completion_tokens_details.reasoning_tokens is already inside output_tokens.
function openaiUsageToClaude(usage) {
  const promptTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0;
  const outputTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0;
  const cachedTokens = usage.prompt_tokens_details?.cached_tokens;
  const cacheCreationTokens = usage.prompt_tokens_details?.cache_creation_tokens;
  const cacheReadTokens = typeof cachedTokens === "number" ? cachedTokens : 0;
  const cacheCreateTokens = typeof cacheCreationTokens === "number" ? cacheCreationTokens : 0;

  const result = {
    input_tokens: promptTokens - cacheReadTokens - cacheCreateTokens,
    output_tokens: outputTokens,
  };
  if (cacheReadTokens > 0) result.cache_read_input_tokens = cacheReadTokens;
  if (cacheCreateTokens > 0) result.cache_creation_input_tokens = cacheCreateTokens;
  return result;
}

// Strip the legacy prefix so the client sees its own tool name.
function openaiToolName(_state, rawName) {
  const name = rawName || "";
  return name.startsWith(CLAUDE_OAUTH_TOOL_PREFIX)
    ? name.slice(CLAUDE_OAUTH_TOOL_PREFIX.length)
    : name;
}

const OPENAI_HOOKS = {
  usageToClaude: openaiUsageToClaude,
  toolName: openaiToolName,
  modelFallback: MODEL_FALLBACK,
};

/**
 * Convert one OpenAI stream chunk into Claude SSE events. Shared with
 * kiro-to-claude.js, whose upstream chunks are OpenAI-shaped too; `hooks`
 * carries the per-upstream differences:
 *   - usageToClaude(usage) → Claude usage object
 *   - toolName(state, rawName) → name shown to the client
 *   - modelFallback: model id when the chunk carries none
 * Returns an array of Claude events, or null when the chunk yields nothing.
 */
export function translateOpenAIChunkToClaude(chunk, state, hooks = OPENAI_HOOKS) {
  if (!chunk?.choices?.[0]) return null;

  const results = [];
  const choice = chunk.choices[0];
  const delta = choice.delta;
  if (!state.toolCalls) state.toolCalls = new Map();

  if (chunk.usage && typeof chunk.usage === "object") {
    state.usage = hooks.usageToClaude(chunk.usage);
  }

  // First chunk - ALWAYS send message_start first
  if (!state.messageStartSent) {
    state.messageStartSent = true;
    state.messageId =
      (typeof chunk.id === "string" && chunk.id.replace("chatcmpl-", "")) || `msg_${Date.now()}`;
    if (!state.messageId || state.messageId === "chat" || state.messageId.length < 8) {
      state.messageId =
        chunk.extend_fields?.requestId || chunk.extend_fields?.traceId || `msg_${Date.now()}`;
    }
    state.model = chunk.model || hooks.modelFallback;
    state.nextBlockIndex = 0;
    results.push({
      type: "message_start",
      message: {
        id: state.messageId,
        type: "message",
        role: ROLE.ASSISTANT,
        model: state.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }

  // Handle reasoning (thinking) across vendor shapes - GLM/DeepSeek/Qwen/MiniMax/etc.
  const reasoningContent = extractReasoningText(delta);
  if (reasoningContent) {
    stopTextBlock(state, results);

    if (!state.thinkingBlockStarted) {
      state.thinkingBlockIndex = state.nextBlockIndex++;
      state.thinkingBlockStarted = true;
      results.push({
        type: "content_block_start",
        index: state.thinkingBlockIndex,
        content_block: { type: CLAUDE_BLOCK.THINKING, thinking: "" },
      });
    }

    results.push({
      type: "content_block_delta",
      index: state.thinkingBlockIndex,
      delta: { type: "thinking_delta", thinking: reasoningContent },
    });
  }

  // Handle regular content
  if (delta?.content) {
    stopThinkingBlock(state, results);

    if (!state.textBlockStarted) {
      state.textBlockIndex = state.nextBlockIndex++;
      state.textBlockStarted = true;
      state.textBlockClosed = false;
      results.push({
        type: "content_block_start",
        index: state.textBlockIndex,
        content_block: { type: CLAUDE_BLOCK.TEXT, text: "" },
      });
    }

    results.push({
      type: "content_block_delta",
      index: state.textBlockIndex,
      delta: { type: "text_delta", text: delta.content },
    });
  }

  // Refusal text has no Claude content block; it rides on stop_details.
  if (typeof delta?.refusal === "string" && delta.refusal) {
    state.refusalText = (state.refusalText || "") + delta.refusal;
  }

  // Tool calls
  if (delta?.tool_calls) {
    for (const tc of delta.tool_calls) {
      const idx = tc.index ?? 0;

      // GLM/fireworks repeats id+null-name on every arg chunk; open block once per idx
      if (tc.id && !state.toolCalls.has(idx)) {
        stopThinkingBlock(state, results);
        stopTextBlock(state, results);

        const toolBlockIndex = state.nextBlockIndex++;
        const toolName = hooks.toolName(state, tc.function?.name);
        state.toolCalls.set(idx, { id: tc.id, name: toolName, blockIndex: toolBlockIndex });

        results.push({
          type: "content_block_start",
          index: toolBlockIndex,
          content_block: {
            type: CLAUDE_BLOCK.TOOL_USE,
            id: tc.id,
            name: toolName,
            input: {},
          },
        });
      }

      if (tc.function?.arguments) {
        const toolInfo = state.toolCalls.get(idx);
        if (toolInfo) {
          // Buffer args instead of streaming — sanitize at finish to fix bad params
          if (!state.toolArgBuffers) state.toolArgBuffers = new Map();
          state.toolArgBuffers.set(
            idx,
            (state.toolArgBuffers.get(idx) || "") + tc.function.arguments,
          );
        }
      }
    }
  }

  // Emit tool deltas early ONLY when the buffer is a complete JSON object —
  // tool args are objects, so the closing brace marks exact completeness.
  // Scalars ("12" of a split "1234") never early-emit and keep accumulating
  // until finish, so sanitization always sees full args and no partial is
  // ever emitted twice.
  // A call cut off by the token limit still streams its raw partial JSON:
  // Anthropic streams partial JSON in input_json_delta and clients parse it at
  // content_block_stop, so it is not reparsed here (YAN-1924).
  if (state.toolArgBuffers?.size) {
    for (const [idx, buffered] of state.toolArgBuffers) {
      if (!choice.finish_reason) {
        const trimmed = buffered.trimStart();
        if (!trimmed.startsWith("{")) continue;
        try {
          JSON.parse(trimmed);
        } catch {
          continue;
        }
      }
      const toolInfo = state.toolCalls.get(idx);
      if (!toolInfo) continue;
      results.push({
        type: "content_block_delta",
        index: toolInfo.blockIndex,
        delta: {
          type: "input_json_delta",
          partial_json: sanitizeToolArgs(toolInfo.name, buffered),
        },
      });
      state.toolArgBuffers.delete(idx);
    }
  }

  // Finish
  if (choice.finish_reason) {
    stopThinkingBlock(state, results);
    stopTextBlock(state, results);

    for (const [, toolInfo] of state.toolCalls) {
      results.push({
        type: "content_block_stop",
        index: toolInfo.blockIndex,
      });
    }

    // Mark finish for later usage injection in stream.js
    state.finishReason = choice.finish_reason;

    // Use tracked usage (will be estimated in stream.js if not valid)
    const finalUsage = state.usage || { input_tokens: 0, output_tokens: 0 };
    const { stopReason, stopDetails } = claudeStopFromOpenAI(
      choice.finish_reason,
      state.refusalText,
    );
    results.push({
      type: "message_delta",
      delta: { stop_reason: stopReason, ...(stopDetails ? { stop_details: stopDetails } : {}) },
      usage: finalUsage,
    });
    results.push({ type: "message_stop" });
  }

  return results.length > 0 ? results : null;
}

// Convert OpenAI stream chunk to Claude format
export function openaiToClaudeResponse(chunk, state) {
  return translateOpenAIChunkToClaude(chunk, state, OPENAI_HOOKS);
}

register(FORMATS.OPENAI, FORMATS.CLAUDE, null, openaiToClaudeResponse);
