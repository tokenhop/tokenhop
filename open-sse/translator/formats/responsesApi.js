import { ROLE, OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";

/**
 * Normalize Responses API input to array format.
 * Accepts string or array, returns array of message items.
 * An empty array is treated like an empty string — providers require at least one user
 * message, so we inject a placeholder rather than forwarding an empty messages[].
 * @param {string|Array} input - raw input from Responses API body
 * @returns {Array|null} normalized array or null if invalid
 */
export function normalizeResponsesInput(input) {
  if (typeof input === "string") {
    const text = input.trim() === "" ? "..." : input;
    return [
      {
        type: RESPONSES_ITEM.MESSAGE,
        role: ROLE.USER,
        content: [{ type: RESPONSES_ITEM.INPUT_TEXT, text }],
      },
    ];
  }
  if (Array.isArray(input)) {
    // Empty input[] would produce messages:[] which all providers reject (#389)
    if (input.length === 0) {
      return [
        {
          type: RESPONSES_ITEM.MESSAGE,
          role: ROLE.USER,
          content: [{ type: RESPONSES_ITEM.INPUT_TEXT, text: "..." }],
        },
      ];
    }
    return input;
  }
  return null;
}

// Strict Responses upstreams reject overlong call_ids with InputValidationError (#393).
export const MAX_RESPONSES_CALL_ID_LEN = 64;

// Fallback ids share one Date.now() when a batch of items is sanitized in a tight
// loop — a per-process sequence keeps same-millisecond ids unique so
// function_call ↔ function_call_output correlation never collides.
let responsesCallIdSeq = 0;

export function clampResponsesCallId(id) {
  if (typeof id !== "string" || !id) return `call_${Date.now()}_${(responsesCallIdSeq += 1)}`;
  return id.length > MAX_RESPONSES_CALL_ID_LEN ? id.substring(0, MAX_RESPONSES_CALL_ID_LEN) : id;
}

// Single-stringify: objects → JSON once; valid JSON strings pass through untouched;
// anything else (partial fragments, empty) falls back to "{}" instead of
// double-encoding and tripping upstream InputValidationError.
export function coerceResponsesArguments(value) {
  if (value === undefined || value === null || value === "") return "{}";
  if (typeof value !== "string") {
    try {
      return JSON.stringify(value);
    } catch {
      return "{}";
    }
  }
  try {
    JSON.parse(value);
    return value;
  } catch {
    return "{}";
  }
}

/**
 * Resolve the `strict` flag to send for a function tool on a Responses upstream.
 * An explicit boolean wins, flat (`tool.strict`) over nested (`tool.function.strict`),
 * matching how the Responses executors resolve name/description/parameters.
 * A Chat Completions-shaped tool without one resolves to `false`: Chat tools are
 * non-strict by default, while Responses treats an absent `strict` as strict and
 * forces every optional field. A flat Responses tool without one stays unset so
 * the upstream default applies.
 * @param {object} tool - function tool declaration (flat or nested)
 * @returns {boolean|undefined} the flag to send, or undefined to omit it
 */
export function resolveFunctionToolStrict(tool) {
  if (typeof tool?.strict === "boolean") return tool.strict;
  const fn = tool?.function;
  if (!fn || typeof fn !== "object") return undefined;
  return typeof fn.strict === "boolean" ? fn.strict : false;
}

// function_call_output.output must be a string — never null/object.
export function coerceResponsesOutput(value) {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) {
    return value
      .map((c) => {
        try {
          return c?.text ?? JSON.stringify(c);
        } catch {
          return String(c);
        }
      })
      .join("");
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Map a Responses `function_call_output.output` to Chat tool-message content.
 * String output passes through; an array of content items (input_text /
 * input_image — Codex sends tool screenshots this way) becomes Chat content
 * parts so images survive as image_url parts instead of JSON text.
 */
export function responsesOutputToChatContent(output) {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return JSON.stringify(output);
  if (output.length === 0) return "";
  return output.map((c) => {
    if (c?.type === RESPONSES_ITEM.INPUT_TEXT || c?.type === RESPONSES_ITEM.OUTPUT_TEXT)
      return { type: OPENAI_BLOCK.TEXT, text: c.text };
    if (c?.type === RESPONSES_ITEM.INPUT_IMAGE)
      return {
        type: OPENAI_BLOCK.IMAGE_URL,
        image_url: { url: c.image_url || c.file_id || "", detail: c.detail || "auto" },
      };
    return c;
  });
}
