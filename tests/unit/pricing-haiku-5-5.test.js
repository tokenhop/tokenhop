// YAN-1058: Claude Haiku 5.5 uses its own official rates, not the Haiku 4.5 wildcard.
// Source: https://platform.claude.com/docs/en/about-claude/pricing (prompts up to 100K tokens).
import { describe, expect, it } from "vitest";
import { calculateCostFromTokens, getPricingForModel } from "../../open-sse/providers/pricing.js";

const HAIKU_5_5 = { input: 0.1, output: 0.5, cached: 0.01, reasoning: 0.5, cache_creation: 0.125 };

describe("Claude Haiku 5.5 pricing", () => {
  it.each([
    ["anthropic", "claude-haiku-5-5"],
    ["claude", "claude-haiku-5-5"],
    ["anthropic", "anthropic/claude-haiku-5-5"],
    ["anthropic", "claude-haiku-5-5-20261001"],
  ])("resolves %s/%s to the official Haiku 5.5 rates", (provider, model) => {
    expect(getPricingForModel(provider, model)).toEqual(HAIKU_5_5);
  });

  it("leaves Haiku 4.5 on its own rates", () => {
    expect(getPricingForModel("anthropic", "claude-haiku-4-5-20251001")).toMatchObject({
      input: 1.0,
      output: 5.0,
    });
    expect(getPricingForModel("anthropic", "claude-haiku-4-5")).toMatchObject({
      input: 1.0,
      output: 5.0,
    });
  });

  it("bills cache reads and writes at the Haiku 5.5 cache rates", () => {
    // 1M prompt = 600K fresh + 300K cache read + 100K cache write; 200K output.
    const cost = calculateCostFromTokens(
      {
        prompt_tokens: 1e6,
        cached_tokens: 3e5,
        cache_creation_input_tokens: 1e5,
        completion_tokens: 2e5,
      },
      getPricingForModel("anthropic", "claude-haiku-5-5"),
    );
    expect(cost).toBeCloseTo(0.6 * 0.1 + 0.3 * 0.01 + 0.1 * 0.125 + 0.2 * 0.5, 12);
  });
});
