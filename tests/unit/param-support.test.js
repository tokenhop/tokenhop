import { describe, it, expect } from "vitest";

import { stripUnsupportedParams } from "../../open-sse/translator/concerns/paramSupport.js";

describe("stripUnsupportedParams", () => {
  it("flattens Cloudflare AI OpenAI content-part arrays", () => {
    const body = {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "hello " },
            { type: "image_url", image_url: { url: "data:image/png;base64,xx" } },
            { type: "text", text: "world" },
          ],
        },
      ],
    };

    expect(() =>
      stripUnsupportedParams("cloudflare-ai", "@cf/meta/llama-3.1-8b-instruct", body),
    ).not.toThrow();
    expect(body.messages[0].content).toBe("hello world");
  });

  it("still drops unsupported GitHub model params", () => {
    const body = { temperature: 0.7, top_p: 1 };

    stripUnsupportedParams("github", "gpt-5.4", body);

    expect(body).toEqual({ top_p: 1 });
  });

  it("clamps VolcEngine Ark GLM max token fields to the model output ceiling", () => {
    const body = {
      max_tokens: 131072,
      max_completion_tokens: 131072,
      max_output_tokens: 131072,
    };

    stripUnsupportedParams("volcengine-ark", "GLM-5.2", body);

    expect(body).toEqual({
      max_tokens: 128000,
      max_completion_tokens: 128000,
      max_output_tokens: 128000,
    });
  });

  it("keeps VolcEngine Ark GLM max tokens when already under the ceiling", () => {
    const body = { max_tokens: 64000 };

    stripUnsupportedParams("volcengine-ark", "GLM-5.2", body);

    expect(body.max_tokens).toBe(64000);
  });

  it.each([
    ["anthropic", "claude-sonnet-5-5"],
    ["claude", "claude-opus-5-5"],
    ["anthropic", "claude-fable-5-1"],
    ["anthropic", "claude-mythos-5-1"],
    ["anthropic", "anthropic/claude-sonnet-5-5-20261001"],
  ])("drops every sampling param for adaptive-only %s/%s", (provider, model) => {
    const body = { temperature: 0.2, top_p: 0.9, top_k: 40, max_tokens: 1024 };

    stripUnsupportedParams(provider, model, body);

    expect(body).toEqual({ max_tokens: 1024 });
  });

  it.each([
    ["anthropic", "claude-sonnet-4-6"],
    ["anthropic", "claude-haiku-5-5"],
  ])("keeps top_k for %s/%s, which has no fixedSampling flag", (provider, model) => {
    const body = { temperature: 0.2, top_p: 0.9, top_k: 40 };

    stripUnsupportedParams(provider, model, body);

    expect(body).toEqual({ top_k: 40 });
  });
});
