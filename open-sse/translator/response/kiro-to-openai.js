/**
 * Kiro to OpenAI Response Translator
 * KiroExecutor decodes the AWS EventStream itself and emits OpenAI chunks (or
 * `{error}` frames); this translator only restores the client's tool names.
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";

// Kiro only accepts sanitized tool names; the request translator leaves the
// reverse map on the stream state so calls come back under the client's names.
function restoreToolName(state, name) {
  const raw = name || "";
  const map = state?.toolNameMap;
  return map && typeof map.get === "function" && map.has(raw) ? map.get(raw) : raw;
}

export function kiroToOpenAIResponse(chunk, state) {
  if (!chunk) return null;

  // Anything other than an OpenAI chunk (e.g. an `{error}` frame) is dropped.
  if (chunk.object !== "chat.completion.chunk" || !chunk.choices) return null;

  if (!state?.toolNameMap?.size) return chunk;
  return {
    ...chunk,
    choices: chunk.choices.map((choice) => {
      const calls = choice?.delta?.tool_calls;
      if (!Array.isArray(calls)) return choice;
      return {
        ...choice,
        delta: {
          ...choice.delta,
          tool_calls: calls.map((tc) =>
            tc?.function?.name
              ? {
                  ...tc,
                  function: { ...tc.function, name: restoreToolName(state, tc.function.name) },
                }
              : tc,
          ),
        },
      };
    }),
  };
}

// Register translator
register(FORMATS.KIRO, FORMATS.OPENAI, null, kiroToOpenAIResponse);
