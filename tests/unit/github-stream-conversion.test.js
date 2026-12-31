// YAN-3932: Copilot's /responses and /v1/messages routes share one SSE → OpenAI
// stream wrapper; only the event converter differs.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { upstream } = vi.hoisted(() => ({ upstream: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", async (original) => ({
  ...(await original()),
  proxyAwareFetch: upstream,
}));

import { GithubExecutor } from "../../open-sse/executors/github.js";

const data = (event) => `data: ${JSON.stringify(event)}`;
const ROUTES = [
  [
    "executeWithResponsesEndpoint",
    "gpt-5.5-codex",
    "responsesUrl",
    [
      data({ type: "response.created", response: { id: "r1" } }),
      data({ type: "response.output_text.delta", delta: "héllo" }),
      data({ type: "response.output_text.delta", delta: " tail" }),
    ],
  ],
  [
    "executeWithMessagesEndpoint",
    "claude-sonnet-4.6",
    "messagesUrl",
    [
      data({ type: "message_start", message: { id: "m1", usage: { input_tokens: 1 } } }),
      data({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "héllo" } }),
      data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " tail" } }),
    ],
  ],
];

// Three-byte chunks split lines and the two-byte "é".
const byteStream = (text) => {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
      controller.close();
    },
  });
};
const textOf = (sse) =>
  sse
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)).choices?.[0]?.delta?.content || "")
    .join("");

describe.each(ROUTES)("%s", (method, model, urlField, events) => {
  let exec;
  const run = (stream) =>
    exec[method]({
      model,
      stream,
      body: { model, messages: [{ role: "user", content: "hi" }] },
      credentials: { copilotToken: "t" },
    });

  beforeEach(() => {
    upstream.mockReset();
    exec = new GithubExecutor();
  });

  it("converts split chunks, skips noise and flushes the unterminated last line", async () => {
    upstream.mockResolvedValue(
      new Response(byteStream(["event: x", "", ...events].join("\n")), {
        status: 200,
        statusText: "Fine",
        headers: { "x-upstream": "1" },
      }),
    );
    const result = await run(true);
    expect(result.url).toBe(exec.config[urlField]);
    expect(upstream.mock.calls[0][0]).toBe(result.url);
    expect(JSON.parse(upstream.mock.calls[0][1].body)).toEqual(
      JSON.parse(JSON.stringify(result.transformedBody)),
    );
    expect(result.headers.Authorization).toBe("Bearer t");
    expect(result.response.status).toBe(200);
    expect(result.response.statusText).toBe("Fine");
    expect(result.response.headers.get("x-upstream")).toBe("1");
    expect(textOf(await result.response.text())).toBe("héllo tail");
  });

  it("forwards a mid-stream [DONE] only when the client streams", async () => {
    const sse = `${[...events, "data: [DONE]"].join("\n")}\n`;
    upstream.mockImplementation(async () => new Response(byteStream(sse)));
    const streamed = await (await run(true)).response.text();
    expect(streamed.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(streamed.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(await (await run(false)).response.text()).not.toContain("[DONE]");
  });

  it("drops an unterminated [DONE]", async () => {
    upstream.mockResolvedValue(new Response(byteStream([...events, "data: [DONE]"].join("\n"))));
    expect(await (await run(true)).response.text()).not.toContain("[DONE]");
  });

  it("passes upstream errors through and handles an empty body", async () => {
    const failed = new Response("bad", { status: 400 });
    upstream.mockResolvedValueOnce(failed);
    expect((await run(true)).response).toBe(failed);

    upstream.mockResolvedValueOnce(new Response(null, { status: 200, headers: { "x-a": "b" } }));
    const { response } = await run(true);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-a")).toBe("b");
    expect(await response.text()).toBe("");
  });
});
