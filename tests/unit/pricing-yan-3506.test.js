// YAN-3506: o3, gpt-5.4/5.5, Claude Fable 5.1/5.2 and Claude Opus 4 resolve to their
// official rates instead of $0 or a looser pattern fallback.
// Sources: https://platform.openai.com/docs/pricing (short-context rates),
// https://platform.claude.com/docs/en/about-claude/pricing.
import { describe, expect, it } from "vitest";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";

describe("YAN-3506 pricing fixes", () => {
  it.each([
    ["openai", "o3", { input: 2.0, output: 8.0, cached: 0.5 }],
    ["openai", "o3-2025-04-16", { input: 2.0, output: 8.0, cached: 0.5 }],
    ["openai", "o3-mini", { input: 1.1, output: 4.4, cached: 0.55 }],
    ["openai", "o3-pro", { input: 20.0, output: 80.0 }],
    ["kilocode", "openai/o3", { input: 2.0, output: 8.0 }],
    ["openai", "gpt-5.4", { input: 2.5, output: 15.0, cached: 0.25 }],
    ["openai", "gpt-5.4-mini", { input: 0.75, output: 4.5, cached: 0.075 }],
    ["openai", "gpt-5.4-nano", { input: 0.2, output: 1.25, cached: 0.02 }],
    ["openai", "gpt-5.4-2026-03-05", { input: 2.5, output: 15.0 }],
    ["openai", "gpt-5.5", { input: 5.0, output: 30.0, cached: 0.5 }],
    ["codex", "gpt-5.5", { input: 5.0, output: 30.0, cached: 0.5 }],
    ["openai", "gpt-5.5-pro", { input: 30.0, output: 180.0 }],
    ["openai", "gpt-5.5-pro-2026-04-23", { input: 30.0, output: 180.0 }],
    ["openai", "gpt-5.4-pro-2026-03-05", { input: 30.0, output: 180.0 }],
    ["openai", "gpt-5.4-mini-2026-03-17", { input: 0.75, output: 4.5 }],
    ["openai", "gpt-5.4-nano-2026-03-17", { input: 0.2, output: 1.25 }],
    ["claude", "claude-fable-5-1", { input: 10.0, output: 50.0, cached: 0.25 }],
    ["claude", "claude-fable-5-1-20260901", { input: 10.0, output: 50.0, cached: 0.25 }],
    ["claude", "claude-fable-5-2", { input: 8.0, output: 40.0, cached: 0.2 }],
    ["claude", "claude-fable-5-2-20261101", { input: 8.0, output: 40.0, cached: 0.2 }],
    ["claude", "claude-fable-5", { input: 10.0, output: 50.0, cached: 1.0 }],
    [
      "anthropic",
      "claude-opus-4-20250514",
      { input: 15.0, output: 75.0, cached: 1.5, reasoning: 75.0, cache_creation: 18.75 },
    ],
  ])("%s/%s resolves to its official rates", (provider, model, expected) => {
    expect(getPricingForModel(provider, model)).toMatchObject(expected);
  });

  it("keeps neighbouring GPT-5 versions on their own rates", () => {
    expect(getPricingForModel("openai", "gpt-5.3-codex")).toMatchObject({ input: 1.75 });
    expect(getPricingForModel("openai", "gpt-5.6")).toMatchObject({ input: 2.5, output: 15.0 });
    expect(getPricingForModel("openai", "gpt-5")).toMatchObject({ input: 1.25, output: 10.0 });
  });
});
