// YAN-1113: Gemini 4 Argon uses Google's published rates, not the generic gemini-* fallback.
// Source: Google's Argon model page says it shares Gemini 4 Carbon's rates
// (https://ai.google.dev/gemini-api/docs/pricing#gemini-4-carbon): $4 input,
// $20 output including thinking, and $0.20 for implicit cache reads.
import { describe, expect, it } from "vitest";
import { calculateCostFromTokens, getPricingForModel } from "../../open-sse/providers/pricing.js";

const ARGON = { input: 4.0, output: 20.0, cached: 0.2, reasoning: 20.0, cache_creation: 4.0 };

describe("Gemini 4 Argon pricing", () => {
  it.each([
    ["antigravity", "gemini-4-argon"],
    ["antigravity", "gemini-4-argon-high"],
    ["antigravity", "gemini-4-argon-medium"],
    ["antigravity", "gemini-4-argon-low"],
    ["gemini", "gemini-4-argon"],
  ])("resolves %s/%s to the published Argon rates", (provider, model) => {
    expect(getPricingForModel(provider, model)).toEqual(ARGON);
  });

  it("bills thinking tokens at the output rate and cache reads at the cached rate", () => {
    // 1M prompt = 800K fresh + 200K cache read; 100K output, of which 60K are thinking.
    const cost = calculateCostFromTokens(
      {
        prompt_tokens: 1e6,
        cached_tokens: 2e5,
        completion_tokens: 1e5,
        reasoning_tokens: 6e4,
      },
      getPricingForModel("antigravity", "gemini-4-argon-high"),
    );
    expect(cost).toBeCloseTo(0.8 * 4 + 0.2 * 0.2 + 0.04 * 20 + 0.06 * 20, 12);
  });
});
