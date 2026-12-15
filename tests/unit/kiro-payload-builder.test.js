/**
 * YAN-3502: claude-to-kiro and openai-to-kiro share one payload builder
 * (open-sse/translator/concerns/kiroPayload.js). Equivalent conversations from
 * either client format must produce the same Kiro payload, so the two request
 * translators can no longer drift (as max_tokens did in YAN-3512).
 */
import { describe, it, expect } from "vitest";
import { claudeToKiroRequest } from "../../open-sse/translator/request/claude-to-kiro.js";
import { openaiToKiroRequest } from "../../open-sse/translator/request/openai-to-kiro.js";
import { finalizeKiroTurns } from "../../open-sse/translator/concerns/kiroPayload.js";

// Drop the per-call timestamp and session id so two builds compare equal.
function stable(payload) {
  const json = JSON.stringify(payload)
    .replace(/Current time is [^\]]+\]/g, "Current time is T]")
    .replace(/"conversationId":"[^"]*"/g, '"conversationId":"C"');
  return JSON.parse(json);
}

const sessionHeaders = { "x-session-id": "yan-3502-parity" };

describe("shared Kiro payload builder", () => {
  it("builds the same payload from equivalent Claude and OpenAI requests", () => {
    const common = { temperature: 0.2, top_p: 0.9, max_tokens: 1234 };
    const credentials = {
      rawHeaders: sessionHeaders,
      providerSpecificData: { authMethod: "api_key", profileArn: "arn:aws:test" },
    };
    const claude = claudeToKiroRequest(
      "claude-sonnet-4.6",
      {
        ...common,
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
          { role: "user", content: "again" },
        ],
      },
      true,
      credentials,
    );
    const openai = openaiToKiroRequest(
      "claude-sonnet-4.6",
      {
        ...common,
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
          { role: "user", content: "again" },
        ],
      },
      true,
      credentials,
    );

    expect(stable(claude)).toEqual(stable(openai));
    expect(claude.inferenceConfig).toEqual({ maxTokens: 1234, temperature: 0.2, topP: 0.9 });
    expect(claude.profileArn).toBe("arn:aws:test");
  });

  it("honours max_completion_tokens on both routes", () => {
    const body = { max_completion_tokens: 777, messages: [{ role: "user", content: "x" }] };
    expect(claudeToKiroRequest("claude-sonnet-4.6", body, true, {}).inferenceConfig).toEqual({
      maxTokens: 777,
    });
    expect(openaiToKiroRequest("claude-sonnet-4.6", body, true, {}).inferenceConfig).toEqual({
      maxTokens: 777,
    });
  });

  it("puts the Claude system text in the content prefix, not a top-level field", () => {
    const payload = claudeToKiroRequest(
      "claude-sonnet-4.6",
      { system: "be terse", messages: [{ role: "user", content: "q" }] },
      true,
      { rawHeaders: sessionHeaders },
    );
    expect(payload.systemPrompt).toBeUndefined();
    expect(payload.conversationState.currentMessage.userInputMessage.content).toContain("be terse");
  });
});

describe("finalizeKiroTurns", () => {
  it("pops the last user turn, keeps trailing assistant turns and merges user runs", () => {
    const turns = [
      { userInputMessage: { content: "a", modelId: "" } },
      {
        userInputMessage: {
          content: "b",
          userInputMessageContext: { toolResults: [{ toolUseId: "t1" }] },
        },
      },
      { assistantResponseMessage: { content: "r" } },
      { userInputMessage: { content: "c" } },
      { assistantResponseMessage: { content: "tail" } },
    ];
    const { history, currentMessage } = finalizeKiroTurns(turns, "m1");

    expect(currentMessage.userInputMessage.content).toBe("c");
    expect(history).toEqual([
      {
        userInputMessage: {
          content: "a\n\nb",
          modelId: "m1",
          userInputMessageContext: { toolResults: [{ toolUseId: "t1" }] },
        },
      },
      { assistantResponseMessage: { content: "r" } },
      { assistantResponseMessage: { content: "tail" } },
    ]);
  });

  it("creates an empty current message when there is no user turn", () => {
    const { currentMessage } = finalizeKiroTurns(
      [{ assistantResponseMessage: { content: "x" } }],
      "m1",
    );
    expect(currentMessage).toEqual({ userInputMessage: { content: "", modelId: "m1" } });
  });
});
