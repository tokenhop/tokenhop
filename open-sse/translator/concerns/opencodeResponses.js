import {
  clampResponsesCallId,
  coerceResponsesArguments,
  coerceResponsesOutput,
  resolveFunctionToolStrict,
} from "../formats/responsesApi.js";
import { OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";

const MAX_TOOL_NAME_LEN = 128;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Flatten Chat Completions tool declarations into the Responses flat shape and
// drop hosted/nameless tools the /responses endpoint rejects.
export function normalizeResponsesTools(body) {
  if (!Array.isArray(body.tools)) return;
  const validNames = new Set();
  body.tools = body.tools.filter((tool) => {
    if (!isObject(tool)) return false;
    const fn = isObject(tool.function) ? tool.function : null;
    const rawName = [tool.name, fn?.name].find((value) => typeof value === "string") ?? "";
    const name = rawName.trim();
    if (!name) return false;
    const description = [tool.description, fn?.description].find(
      (value) => typeof value === "string",
    );
    let parameters = [tool.parameters, fn?.parameters].find(isObject) ?? {
      type: "object",
      properties: {},
    };
    // Mirror the request translator: {type:"object"} without properties is rejected
    // by strict Responses backends, so fill in the empty properties map.
    if (parameters.type === "object" && !parameters.properties)
      parameters = { ...parameters, properties: {} };
    const strict = resolveFunctionToolStrict(tool);
    for (const k of Object.keys(tool)) delete tool[k];
    tool.type = OPENAI_BLOCK.FUNCTION;
    tool.name = name.slice(0, MAX_TOOL_NAME_LEN);
    if (description) tool.description = description;
    tool.parameters = parameters;
    if (strict !== undefined) tool.strict = strict;
    validNames.add(tool.name);
    return true;
  });
  const choice = body.tool_choice;
  if (isObject(choice) && choice.type === OPENAI_BLOCK.FUNCTION) {
    const name = typeof choice.name === "string" ? choice.name.trim() : "";
    if (!validNames.has(name)) delete body.tool_choice;
  }
}

// Native Responses requests bypass translation, so normalize tool items before
// sending them to either OpenCode Responses endpoint.
export function sanitizeResponsesItems(body) {
  if (!Array.isArray(body.input)) return;
  body.input = body.input.filter((item) => {
    if (!isObject(item)) return true;
    // OpenCode Responses runs statelessly, and pooled upstream accounts can
    // reject prior-turn reasoning issued under a different session or account.
    if (item.type === RESPONSES_ITEM.REASONING) return false;
    delete item.encrypted_content;
    delete item.reasoning_encrypted_content;
    if (item.type === RESPONSES_ITEM.FUNCTION_CALL) {
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!name) return false;
      item.name = name.slice(0, MAX_TOOL_NAME_LEN);
      item.call_id = clampResponsesCallId(item.call_id);
      item.arguments = coerceResponsesArguments(item.arguments);
      return true;
    }
    if (item.type === RESPONSES_ITEM.FUNCTION_CALL_OUTPUT) {
      item.call_id = clampResponsesCallId(item.call_id);
      item.output = coerceResponsesOutput(item.output);
      return true;
    }
    return true;
  });
}
