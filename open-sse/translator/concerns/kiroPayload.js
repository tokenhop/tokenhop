// Shared Kiro / AWS CodeWhisperer `GenerateAssistantResponse` payload builder.
// claude-to-kiro and openai-to-kiro differ only in how they turn client
// messages into Kiro turns; everything after that (model intent, thinking,
// profile ARN, session replay, canonicalization, inferenceConfig, tool-name
// map) lives here so the two request translators cannot drift apart.
import { applyKiroSessionReplay } from "../../utils/kiroSessionReplay.js";
import { resolveContinuationId, resolveSessionIdentity } from "../../utils/sessionManager.js";
import {
  resolveKiroModelIntent,
  applyKiroThinkingOverride,
  resolveKiroThinkingBudget,
  buildThinkingSystemPrefix,
  KIRO_AGENTIC_SYSTEM_PROMPT,
  resolveDefaultProfileArn,
  buildKiroAdditionalModelRequestFieldsForModel,
  usesKiroNativeGptEffort,
} from "../../config/kiroConstants.js";
import { canonicalizeKiroConversation, normalizeKiroToolSpecs } from "./kiroConversation.js";

const DEFAULT_KIRO_MAX_TOKENS = 32000;

/**
 * Turn the flat list of converted Kiro turns into { history, currentMessage }:
 * the last user turn becomes currentMessage (trailing assistant turns stay in
 * history), empty contexts are dropped, every user turn carries the model id,
 * and consecutive user turns merge because Kiro requires alternating roles.
 */
export function finalizeKiroTurns(turns, model) {
  const history = turns;
  let currentMessage = null;

  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].userInputMessage) {
      currentMessage = history.splice(i, 1)[0];
      break;
    }
  }

  for (const item of history) {
    if (
      item.userInputMessage?.userInputMessageContext &&
      Object.keys(item.userInputMessage.userInputMessageContext).length === 0
    ) {
      delete item.userInputMessage.userInputMessageContext;
    }
    if (item.userInputMessage && !item.userInputMessage.modelId) {
      item.userInputMessage.modelId = model;
    }
  }

  // Merging also combines userInputMessageContext so the second turn's
  // toolResults and tools are not silently dropped.
  const mergedHistory = [];
  for (const current of history) {
    const prev = mergedHistory[mergedHistory.length - 1];
    if (current.userInputMessage && prev?.userInputMessage) {
      prev.userInputMessage.content += `\n\n${current.userInputMessage.content}`;
      const prevCtx = prev.userInputMessage.userInputMessageContext;
      const curCtx = current.userInputMessage.userInputMessageContext;
      if (curCtx) {
        if (!prevCtx) {
          prev.userInputMessage.userInputMessageContext = curCtx;
        } else {
          if (curCtx.toolResults?.length > 0) {
            prevCtx.toolResults = [...(prevCtx.toolResults || []), ...curCtx.toolResults];
          }
          if (curCtx.tools?.length > 0) {
            prevCtx.tools = [...(prevCtx.tools || []), ...curCtx.tools];
          }
        }
      }
    } else {
      mergedHistory.push(current);
    }
  }

  // No user turn at all (only assistant messages): give tools and content a
  // minimal currentMessage to land in.
  if (!currentMessage) {
    currentMessage = { userInputMessage: { content: "", modelId: model } };
  }

  return { history: mergedHistory, currentMessage };
}

// api_key / idc / external_idp carry an account-specific (or token-bound)
// profile. The shared builder-id/social default ARN belongs to a different
// account and triggers 403 "bearer token invalid", so never fall back to it:
// send the resolved ARN, or nothing so CodeWhisperer uses the token's own
// default profile. Only OAuth/social keep the shared placeholder.
function resolveProfileArn(credentials) {
  const data = credentials?.providerSpecificData;
  const authMethod = data?.authMethod;
  const accountBoundAuth =
    authMethod === "api_key" || authMethod === "idc" || authMethod === "external_idp";
  return accountBoundAuth
    ? data?.profileArn || ""
    : data?.profileArn || resolveDefaultProfileArn(authMethod);
}

/**
 * Build a Kiro payload from a client request body.
 *
 * Handles the tokenhop-synthetic `-agentic` / `-thinking` model suffixes and
 * thinking/reasoning detection (Anthropic-Beta header, Claude `thinking`,
 * OpenAI `reasoning_effort`, magic tags, model hints). Supported models get
 * Kiro's schema-specific effort fields; legacy prompt tags remain only for
 * models that need them.
 *
 * @param {object} options
 * @param {string} options.model           client model id (may carry suffixes)
 * @param {object} options.body            client request body
 * @param {object} [options.credentials]
 * @param {(messages: object[], upstreamModel: string) => {history, currentMessage}} options.convertMessages
 * @param {string} [options.systemInstruction] client system text, appended to the system prompt
 * @param {string} options.route           log label, e.g. "claude → kiro"
 * @returns {object|null} the payload, or null when the conversation cannot be made valid
 */
export function buildKiroPayload({
  model,
  body,
  credentials,
  convertMessages,
  systemInstruction = "",
  route,
}) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const tools = Array.isArray(body.tools) ? body.tools : [];
  // max_completion_tokens is the newer OpenAI spelling (o-series/gpt-5 clients send only it)
  const maxTokens = body.max_tokens || body.max_completion_tokens || DEFAULT_KIRO_MAX_TOKENS;
  const temperature = body.temperature;
  const topP = body.top_p;

  const modelIntent = resolveKiroModelIntent(model);
  const { upstream: upstreamModel, agentic } = modelIntent;
  const thinkingBody = applyKiroThinkingOverride(body, modelIntent.thinkingOverride);
  const thinkingBudget = resolveKiroThinkingBudget(
    thinkingBody,
    credentials?.rawHeaders,
    modelIntent.model,
  );
  const additionalModelRequestFields = buildKiroAdditionalModelRequestFieldsForModel(
    thinkingBody,
    upstreamModel,
  );
  const usesNativeGptEffort = usesKiroNativeGptEffort(thinkingBody, upstreamModel);

  const { specs: toolSpecs, nameMap } = normalizeKiroToolSpecs(tools);
  const { history, currentMessage } = convertMessages(messages, upstreamModel);
  const profileArn = resolveProfileArn(credentials);

  // The system prompt travels inside the first user turn's content (contentPrefix):
  // the CodeWhisperer surface rejects a top-level `systemPrompt` with
  // 400 REQUEST_BODY_INVALID, so the value below is only a replay cache key.
  const timestamp = new Date().toISOString();
  const systemPromptParts = [];
  if (thinkingBudget !== null && !usesNativeGptEffort) {
    systemPromptParts.push(buildThinkingSystemPrefix(thinkingBudget));
  }
  if (agentic) systemPromptParts.push(KIRO_AGENTIC_SYSTEM_PROMPT);
  if (systemInstruction) systemPromptParts.push(systemInstruction);
  const systemPrompt = systemPromptParts.filter(Boolean).join("\n\n");
  const currentTimeContext = `[Context: Current time is ${timestamp}]`;
  const contentPrefix = [systemPrompt, currentTimeContext].filter(Boolean).join("\n\n");

  const sessionIdentity = resolveSessionIdentity({
    headers: credentials?.rawHeaders,
    body,
    connectionId: credentials?.connectionId,
    scope: "kiro",
  });
  const conversationId = sessionIdentity.sessionId;
  resolveContinuationId({
    sessionId: conversationId,
    connectionId: credentials?.connectionId,
    scope: "kiro",
    ephemeral: sessionIdentity.ephemeral,
  });
  const replay = applyKiroSessionReplay({
    conversationId,
    connectionId: credentials?.connectionId,
    modelId: upstreamModel,
    systemPrompt,
    contentPrefix,
    currentContentPrefix: currentTimeContext,
    history,
    currentMessage,
  });
  const canonical = canonicalizeKiroConversation({
    history: replay.history,
    currentMessage: replay.currentMessage,
    modelId: upstreamModel,
    toolSpecs,
    nameMap,
  });
  // canonicalizeKiroConversation() already ran its second-chance repair (flatten
  // every structured tool turn to text, then re-validate). A body that is STILL
  // invalid here cannot be made shippable, and Kiro answers it with
  // 400 {"message":"Improperly formed request.","reason":"REQUEST_BODY_INVALID"}.
  // Fail locally instead: chatCore turns a falsy return into a 400 without
  // spending an upstream call or a per-account cooldown. The taxonomy
  // (role:N | pair:N | id:N | spec:N | orphan:0 | current) names the offending
  // turn so the shape can be diagnosed from the log alone.
  if (!canonical.valid) {
    console.error(
      `[Kiro] refusing invalid conversation (${route}): ${(canonical.errors || []).join(", ") || "unknown"} | turns=${(canonical.history || []).length + 1}`,
    );
    return null;
  }
  const replayCurrent = canonical.currentMessage.userInputMessage;

  const payload = {
    conversationState: {
      chatTriggerType: "MANUAL",
      conversationId,
      currentMessage: {
        userInputMessage: {
          content: replayCurrent.content || "",
          modelId: upstreamModel,
          origin: "AI_EDITOR",
          ...(replayCurrent.images?.length > 0 && { images: replayCurrent.images }),
          ...(replayCurrent.userInputMessageContext && {
            userInputMessageContext: replayCurrent.userInputMessageContext,
          }),
        },
      },
      history: canonical.history,
    },
  };

  if (profileArn) payload.profileArn = profileArn;
  if (additionalModelRequestFields) {
    payload.additionalModelRequestFields = additionalModelRequestFields;
  }

  payload.inferenceConfig = { maxTokens };
  if (temperature !== undefined) payload.inferenceConfig.temperature = temperature;
  if (topP !== undefined) payload.inferenceConfig.topP = topP;

  // Non-enumerable hint so the executor can route the upstream model id.
  Object.defineProperty(payload, "_kiroUpstreamModel", {
    value: upstreamModel,
    enumerable: false,
  });

  // Kiro tool specs get sanitized names (`mcp__a__b` → `mcp_a_b`); keep the
  // reverse map so tool calls stream back under the client's own names.
  const restoredToolNames = new Map();
  for (const [original, sanitized] of nameMap) {
    if (original !== sanitized) restoredToolNames.set(sanitized, original);
  }
  if (restoredToolNames.size) payload._toolNameMap = restoredToolNames;
  return payload;
}
