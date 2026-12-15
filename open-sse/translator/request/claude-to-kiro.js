/**
 * Claude → Kiro Request Translator (DIRECT route, no OpenAI pivot)
 *
 * Converts Anthropic Messages API requests straight to Kiro / AWS
 * CodeWhisperer `GenerateAssistantResponse` payloads. This is the function the
 * direct `claude:kiro` route in ../index.js uses; it is NOT reached through the
 * claude→openai→kiro pivot.
 *
 * After session replay it delegates to the shared Kiro conversation
 * canonicalizer. That layer enforces adjacent one-to-one tool use/results,
 * repairs partial parallel calls, and flattens compacted structured references
 * that can no longer be represented safely.
 *
 * It also handles the tokenhop-synthetic `-agentic` / `-thinking` suffixes and
 * the `<thinking_mode>enabled</thinking_mode>` reasoning trigger through the
 * shared buildKiroPayload (../concerns/kiroPayload.js).
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { DEFAULT_IMAGE_MIME, ROLE, CLAUDE_BLOCK } from "../schema/index.js";
import { kiroEmptyUserContent } from "../concerns/kiroConversation.js";
import { buildKiroPayload, finalizeKiroTurns } from "../concerns/kiroPayload.js";

/**
 * Convert Claude messages to Kiro history + currentMessage.
 * Kiro requires alternating user/assistant turns; consecutive same-role
 * messages are merged.
 */
function convertClaudeMessagesToKiro(messages, model) {
  const history = [];

  let pendingUserContent = [];
  let pendingAssistantContent = [];
  let pendingToolResults = [];
  let pendingImages = [];
  let currentRole = null;

  const flushPending = () => {
    if (currentRole === ROLE.USER) {
      const content =
        pendingUserContent.join("\n\n").trim() ||
        kiroEmptyUserContent(pendingToolResults.length > 0);
      const userMsg = { userInputMessage: { content, modelId: model } };

      if (pendingImages.length > 0) {
        userMsg.userInputMessage.images = pendingImages;
      }
      if (pendingToolResults.length > 0) {
        userMsg.userInputMessage.userInputMessageContext = {
          toolResults: pendingToolResults,
        };
      }
      history.push(userMsg);
      pendingUserContent = [];
      pendingToolResults = [];
      pendingImages = [];
    } else if (currentRole === ROLE.ASSISTANT) {
      const content = pendingAssistantContent.join("\n\n").trim() || "...";
      history.push({ assistantResponseMessage: { content } });
      pendingAssistantContent = [];
    }
  };

  for (const msg of messages) {
    // Mid-conversation system turns fold into the user turn at their position,
    // wrapped as <instructions> like openai-to-kiro (Kiro has no system role).
    const isInstruction = msg.role === ROLE.SYSTEM;
    const role = isInstruction ? ROLE.USER : msg.role;
    const pushText = (text) => {
      if (!isInstruction) pendingUserContent.push(text);
      else if (text) pendingUserContent.push(`<instructions>\n${text}\n</instructions>`);
    };
    if (role !== currentRole && currentRole !== null) flushPending();
    currentRole = role;

    if (role === ROLE.USER) {
      if (typeof msg.content === "string") {
        pushText(msg.content);
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === CLAUDE_BLOCK.TEXT) {
            pushText(block.text);
          } else if (block.type === CLAUDE_BLOCK.IMAGE && block.source?.type === "base64") {
            const mediaType = block.source.media_type || DEFAULT_IMAGE_MIME;
            const format = mediaType.split("/")[1] || mediaType;
            pendingImages.push({ format, source: { bytes: block.source.data } });
          } else if (block.type === CLAUDE_BLOCK.TOOL_RESULT) {
            let resultContent = "";
            if (typeof block.content === "string") {
              resultContent = block.content;
            } else if (Array.isArray(block.content)) {
              // Images a tool returned (screenshots) ride along as user images;
              // Kiro tool results are text-only.
              let hasImage = false;
              for (const c of block.content) {
                if (c?.type === CLAUDE_BLOCK.IMAGE && c.source?.type === "base64") {
                  hasImage = true;
                  const imageType = c.source.media_type || DEFAULT_IMAGE_MIME;
                  pendingImages.push({
                    format: imageType.split("/")[1] || imageType,
                    source: { bytes: c.source.data },
                  });
                }
              }
              resultContent =
                block.content
                  .filter((c) => c.type === CLAUDE_BLOCK.TEXT)
                  .map((c) => c.text)
                  .join("\n") || (hasImage ? "(image attached)" : JSON.stringify(block.content));
            } else if (block.content) {
              resultContent = JSON.stringify(block.content);
            }
            pendingToolResults.push({
              toolUseId: block.tool_use_id,
              status: block.is_error ? "error" : "success",
              content: [{ text: resultContent }],
            });
          }
        }
      }
    } else if (role === ROLE.ASSISTANT) {
      let textContent = "";
      const toolUses = [];
      if (typeof msg.content === "string") {
        textContent = msg.content;
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === CLAUDE_BLOCK.TEXT) {
            textContent += block.text;
          } else if (block.type === CLAUDE_BLOCK.TOOL_USE) {
            toolUses.push({
              toolUseId: block.id,
              name: block.name,
              input: block.input || {},
            });
          }
        }
      }
      if (textContent) pendingAssistantContent.push(textContent);

      if (toolUses.length > 0) {
        flushPending();
        const lastMsg = history[history.length - 1];
        if (lastMsg?.assistantResponseMessage) {
          lastMsg.assistantResponseMessage.toolUses = toolUses;
        }
        currentRole = null;
      }
    }
  }

  if (currentRole !== null) flushPending();

  return finalizeKiroTurns(history, model);
}

function extractClaudeSystemText(system) {
  if (!system) return "";
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system
      .map((s) => {
        if (typeof s === "string") return s;
        return s?.text || "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * Build a Kiro payload directly from a Claude Messages API request body.
 */
export function claudeToKiroRequest(model, body, _stream, credentials) {
  return buildKiroPayload({
    model,
    body,
    credentials,
    convertMessages: convertClaudeMessagesToKiro,
    systemInstruction: extractClaudeSystemText(body.system),
    route: "claude → kiro",
  });
}

register(FORMATS.CLAUDE, FORMATS.KIRO, claudeToKiroRequest, null);
