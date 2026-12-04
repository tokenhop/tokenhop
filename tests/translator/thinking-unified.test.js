// Unit tests for unified thinking normalization (thinkingUnified.js).
// Covers extract, suffix parse, and per-provider apply.
import { describe, it, expect } from "vitest";
import {
  parseSuffix,
  extractThinking,
  applyThinking,
} from "../../open-sse/translator/concerns/thinkingUnified.js";
import { extractReasoningText } from "../../open-sse/translator/concerns/reasoning.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";

const apply = (targetFormat, model, body, provider) => {
  const b = JSON.parse(JSON.stringify(body));
  applyThinking(targetFormat, model, b, provider);
  return b;
};

describe("parseSuffix", () => {
  it("parses level suffix", () => {
    expect(parseSuffix("gpt-5(high)")).toEqual({
      cleanModel: "gpt-5",
      override: { mode: "level", level: "high" },
    });
  });
  it("parses ultra suffix", () => {
    expect(parseSuffix("gpt-5.6-sol(ultra)")).toEqual({
      cleanModel: "gpt-5.6-sol",
      override: { mode: "level", level: "ultra" },
    });
  });
  it("parses numeric budget suffix", () => {
    expect(parseSuffix("model(8192)")).toEqual({
      cleanModel: "model",
      override: { mode: "budget", budget: 8192 },
    });
  });
  it("parses auto / none", () => {
    expect(parseSuffix("m(auto)").override).toEqual({ mode: "auto" });
    expect(parseSuffix("m(none)").override).toEqual({ mode: "none" });
  });
  it("no suffix → passthrough", () => {
    expect(parseSuffix("claude-opus-4.7")).toEqual({
      cleanModel: "claude-opus-4.7",
      override: null,
    });
  });
});

describe("extractThinking", () => {
  it("claude enabled+budget", () => {
    expect(extractThinking({ thinking: { type: "enabled", budget_tokens: 4096 } })).toEqual({
      mode: "budget",
      budget: 4096,
    });
  });
  it("claude disabled", () => {
    expect(extractThinking({ thinking: { type: "disabled" } })).toEqual({ mode: "none" });
  });
  it("openai reasoning_effort", () => {
    expect(extractThinking({ reasoning_effort: "high" })).toEqual({ mode: "level", level: "high" });
  });
  it("responses reasoning.effort none", () => {
    expect(extractThinking({ reasoning: { effort: "none" } })).toEqual({ mode: "none" });
  });
  it("gemini thinkingBudget 0 → none", () => {
    expect(extractThinking({ thinkingConfig: { thinkingBudget: 0 } })).toEqual({ mode: "none" });
  });
  it("qwen enable_thinking false", () => {
    expect(extractThinking({ enable_thinking: false })).toEqual({ mode: "none" });
  });
  it("no intent → null", () => {
    expect(extractThinking({ messages: [] })).toBeNull();
  });
  it("reasoning_effort wins over thinking:{type:enabled} (no budget)", () => {
    expect(
      extractThinking({
        thinking: { type: "enabled" },
        reasoning_effort: "high",
      }),
    ).toEqual({ mode: "level", level: "high" });
  });
  it("reasoning.effort wins over thinking:{type:enabled} (no budget)", () => {
    expect(
      extractThinking({
        thinking: { type: "enabled" },
        reasoning: { effort: "medium" },
      }),
    ).toEqual({ mode: "level", level: "medium" });
  });
});

describe("applyThinking per provider format", () => {
  it("claude 4.6+ → adaptive thinking + output_config (no budget_tokens)", () => {
    const out = apply("claude", "claude-opus-4.7", { reasoning_effort: "high" }, "claude");
    expect(out.output_config).toEqual({ effort: "high" });
    // Anthropic: on Opus 4.6/4.7/4.8 and Sonnet 4.6 thinking stays OFF unless
    // thinking:{type:"adaptive"} is sent explicitly; output_config alone is not
    // enough (and Anthropic-compatible shims like Copilot default off even on
    // Sonnet 5). Both fields together are the documented adaptive shape.
    expect(out.thinking).toEqual({ type: "adaptive" });
  });
  it("claude adaptive thinking maps auto effort to a supported level", () => {
    const out = apply("claude", "claude-opus-4.7", { thinking: { type: "adaptive" } }, "claude");
    expect(out.output_config).toEqual({ effort: "high" });
    expect(out.thinking).toEqual({ type: "adaptive" });
  });
  it("permanently adaptive Claude maps auto effort without adding a thinking switch", () => {
    const out = apply("claude", "claude-fable-5-1", { thinking: { type: "adaptive" } }, "claude");
    expect(out.output_config).toEqual({ effort: "high" });
    expect(out.thinking).toBeUndefined();
  });
  it("Fable 5.1 → effort without a redundant thinking switch", () => {
    const out = apply("claude", "claude-fable-5-1", { reasoning_effort: "high" }, "claude");
    expect(out.output_config).toEqual({ effort: "high" });
    expect(out.thinking).toBeUndefined();
  });
  it("Opus 5.5 clamps reasoning none to low effort instead of disabling thinking", () => {
    // Opus 5.5 rejects thinking:{type:"disabled"} with a 400 at every effort level.
    const out = apply("claude", "claude-opus-5-5", { reasoning_effort: "none" }, "claude");
    expect(out.thinking).toBeUndefined();
    expect(out.output_config).toEqual({ effort: "low" });
  });
  it("Claude 5.x adaptive-only models never emit enabled/disabled thinking", () => {
    for (const model of [
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "claude-fable-5-1",
      "claude-mythos-5-1",
    ]) {
      for (const provider of ["claude", "anthropic"]) {
        const high = apply("claude", model, { reasoning_effort: "high" }, provider);
        expect(high.output_config).toEqual({ effort: "high" });
        expect(high.thinking).toBeUndefined();
        const budget = apply(
          "claude",
          model,
          { thinking: { type: "enabled", budget_tokens: 8000 } },
          provider,
        );
        expect(budget.thinking).toBeUndefined();
        expect(budget.output_config?.effort).toBeTruthy();
        const none = apply("claude", model, { reasoning_effort: "none" }, provider);
        // Sonnet 5.5 turns thinking off with between_tools (YAN-1040); the others clamp.
        expect(none.thinking).toEqual(
          model === "claude-sonnet-5-5" ? { type: "between_tools" } : undefined,
        );
        expect(none.output_config).toEqual({ effort: "low" });
      }
    }
  });
  it("Sonnet 5.5 none → between_tools alone, effort clamped to high, never display (YAN-1040)", () => {
    for (const provider of ["claude", "anthropic"]) {
      for (const [effort, expected] of [
        ["low", "low"],
        ["medium", "medium"],
        ["high", "high"],
        ["xhigh", "high"],
        ["max", "high"],
      ]) {
        const out = apply(
          "claude",
          "claude-sonnet-5-5(none)",
          {
            thinking: { type: "adaptive", display: "summarized" },
            output_config: { effort, format: { type: "json_schema" } },
          },
          provider,
        );
        expect(out.thinking).toEqual({ type: "between_tools" });
        expect(out.output_config).toEqual({ effort: expected, format: { type: "json_schema" } });
      }
      const disabled = apply(
        "claude",
        "claude-sonnet-5-5",
        { thinking: { type: "disabled", display: "summarized" } },
        provider,
      );
      expect(disabled.thinking).toEqual({ type: "between_tools" });
      expect(disabled.output_config).toEqual({ effort: "low" });
    }
    expect(getThinkingLevels("anthropic", "claude-sonnet-5-5")).toContain("none");
    expect(getThinkingLevels("anthropic", "claude-opus-5-5")).not.toContain("none");
    expect(getThinkingLevels("anthropic-compatible-x", "claude-sonnet-5-5")).not.toContain("none");
    // Third-party Claude-compatible providers keep the old clamp (no between_tools).
    const thirdParty = apply(
      "claude",
      "claude-sonnet-5-5",
      { reasoning_effort: "none" },
      "anthropic-compatible-x",
    );
    expect(thirdParty.thinking?.type).not.toBe("between_tools");
  });
  it("Haiku 5.5 is adaptive-only: effort xhigh/max kept, never enabled, none → disabled", () => {
    for (const provider of ["claude", "anthropic"]) {
      for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
        const out = apply("claude", "claude-haiku-5-5", { reasoning_effort: effort }, provider);
        expect(out.thinking).toEqual({ type: "adaptive" });
        expect(out.output_config).toEqual({ effort });
      }
      const adaptive = apply(
        "claude",
        "claude-haiku-5-5",
        { thinking: { type: "adaptive" }, output_config: { effort: "xhigh" } },
        provider,
      );
      expect(adaptive.output_config).toEqual({ effort: "xhigh" });
      const budget = apply(
        "claude",
        "claude-haiku-5-5",
        { thinking: { type: "enabled", budget_tokens: 8000 } },
        provider,
      );
      expect(budget.thinking).toEqual({ type: "adaptive" });
      expect(budget.output_config?.effort).toBeTruthy();
      const none = apply("claude", "claude-haiku-5-5", { reasoning_effort: "none" }, provider);
      expect(none.thinking).toEqual({ type: "disabled" });
      expect(none.output_config).toBeUndefined();
      const noneSuffix = apply(
        "claude",
        "claude-haiku-5-5(none)",
        { reasoning_effort: "max" },
        provider,
      );
      expect(noneSuffix.thinking).toEqual({ type: "disabled" });
    }
  });
  it("Haiku 4.5 unchanged: enabled+budget, no output_config.effort", () => {
    const out = apply("claude", "claude-haiku-4-5", { reasoning_effort: "xhigh" }, "anthropic");
    expect(out.thinking?.type).toBe("enabled");
    expect(out.thinking.budget_tokens).toBeGreaterThan(0);
    expect(out.output_config?.effort).toBeUndefined();
  });
  it("claude haiku → enabled+budget", () => {
    const out = apply("claude", "claude-haiku-4.5", { reasoning_effort: "high" }, "claude");
    expect(out.thinking).toEqual({ type: "enabled", budget_tokens: 24576 });
  });
  it("claude-budget/hunyuan auto intent → concrete budget_tokens (enabled without one is a 400)", () => {
    const haiku = apply("claude", "claude-haiku-4.5", { thinking: { type: "adaptive" } }, "claude");
    expect(haiku.thinking).toEqual({ type: "enabled", budget_tokens: 24576 });
    const hy = apply("openai", "hunyuan-turbos-latest", { enable_thinking: true }, "custom");
    expect(hy.thinking).toEqual({ type: "enabled", budget_tokens: 24576 });
  });
  it("gemini-3 → thinkingLevel", () => {
    const out = apply("gemini", "gemini-3-pro", { reasoning_effort: "medium" }, "gemini");
    expect(out.generationConfig.thinkingConfig.thinkingLevel).toBe("medium");
  });
  it("gemini-3 clamps unsupported max/xhigh thinking levels to high", () => {
    const outMax = apply("gemini", "gemini-3-pro", { reasoning_effort: "max" }, "gemini");
    const outXhigh = apply("gemini", "gemini-3-pro", { reasoning_effort: "xhigh" }, "gemini");
    expect(outMax.generationConfig.thinkingConfig.thinkingLevel).toBe("high");
    expect(outXhigh.generationConfig.thinkingConfig.thinkingLevel).toBe("high");
  });
  it("gemini-3 maps auto thinking level to high instead of sending unsupported auto", () => {
    const out = apply("gemini", "gemini-3-pro", { reasoning_effort: "auto" }, "gemini");
    expect(out.generationConfig.thinkingConfig.thinkingLevel).toBe("high");
  });
  it("gemini-3 high thinking raises too-small maxOutputTokens", () => {
    const out = apply(
      "gemini-cli",
      "gemini-3.1-pro-preview",
      {
        request: { generationConfig: { maxOutputTokens: 128 } },
        reasoning_effort: "high",
      },
      "gemini-cli",
    );
    expect(out.request.generationConfig.thinkingConfig).toEqual({
      thinkingLevel: "high",
      includeThoughts: true,
    });
    expect(out.request.generationConfig.maxOutputTokens).toBe(65535);
  });
  it("gemini-2.5 → thinkingBudget", () => {
    const out = apply("gemini", "gemini-2.5-flash", { reasoning_effort: "high" }, "gemini");
    expect(out.generationConfig.thinkingConfig.thinkingBudget).toBe(24576);
    expect(out.generationConfig.thinkingConfig.thinkingLevel).toBeUndefined();
  });
  it("gemini-2.5 budget thinking keeps enough room for answer tokens", () => {
    const out = apply(
      "gemini-cli",
      "gemini-2.5-pro",
      {
        request: { generationConfig: { maxOutputTokens: 1024 } },
        reasoning_effort: "high",
      },
      "gemini-cli",
    );
    expect(out.request.generationConfig.thinkingConfig).toEqual({
      thinkingBudget: 24576,
      includeThoughts: true,
    });
    expect(out.request.generationConfig.maxOutputTokens).toBe(32768);
  });
  it("GLM off → enable_thinking:false (not thinking.disabled)", () => {
    const out = apply("openai", "glm-4.6", { reasoning_effort: "none" }, "glm");
    expect(out.enable_thinking).toBe(false);
    expect(out.thinking).toBeUndefined();
  });
  it.each([
    ["high", "high"],
    ["max", "max"],
    ["xhigh", "max"],
    ["low", "low"],
    ["medium", "high"],
    ["minimal", "low"],
  ])("GLM-5.3 %s → reasoning_effort=%s (low|high|max only, per z.ai docs)", (input, expected) => {
    const out = apply("openai", "glm-5.3", { reasoning_effort: input }, "glm-cn");
    expect(out.thinking).toEqual({ type: "enabled" });
    expect(out.reasoning_effort).toBe(expected);
  });
  it("GLM-5.2 also gets reasoning_effort (supported from 5.2 onward)", () => {
    const out = apply("openai", "glm-5.2", { reasoning_effort: "low" }, "glm-cn");
    expect(out.reasoning_effort).toBe("low");
  });
  it("GLM-4.7 (pre-5.2) does not get reasoning_effort — z.ai ignores it", () => {
    const out = apply("openai", "glm-4.7", { reasoning_effort: "low" }, "glm-cn");
    expect(out.thinking).toEqual({ type: "enabled" });
    expect(out.reasoning_effort).toBeUndefined();
  });
  it("Qwen on → enable_thinking + thinking_budget", () => {
    const out = apply("openai", "qwen3-max", { reasoning_effort: "medium" }, "qwen");
    expect(out.enable_thinking).toBe(true);
    expect(out.thinking_budget).toBe(8192);
  });
  it("QwQ cannot disable → clamp minimal", () => {
    const out = apply("openai", "qwq-32b", { reasoning_effort: "none" }, "qwen");
    expect(out.enable_thinking).toBe(true);
  });
  it("DeepSeek → enabled + reasoning_effort high (low→high)", () => {
    const out = apply("openai", "deepseek-v4-pro", { reasoning_effort: "low" }, "deepseek");
    expect(out.thinking).toEqual({ type: "enabled" });
    expect(out.reasoning_effort).toBe("high");
  });
  it("MiMo preview honours an explicit thinking disable (YAN-695)", () => {
    const off = apply(
      "openai",
      "mimo-x-flash-preview",
      { reasoning_effort: "none" },
      "xiaomi-mimo",
    );
    expect(off.thinking).toEqual({ type: "disabled" });
    const claudeOff = apply(
      "openai",
      "mimo-x-pro-preview",
      { thinking: { type: "disabled" } },
      "xiaomi-mimo",
    );
    expect(claudeOff.thinking).toEqual({ type: "disabled" });
    const on = apply("openai", "mimo-x-pro-preview", { reasoning_effort: "high" }, "xiaomi-mimo");
    expect(on.thinking).toEqual({ type: "enabled" });
  });
  it("OpenCode Go GLM gets reasoning_effort, never z.ai's native thinking field (YAN-681)", () => {
    const out = apply("openai", "glm-5.3-flash", { reasoning_effort: "high" }, "opencode-go");
    expect(out.thinking).toBeUndefined();
    expect(out.reasoning_effort).toBe("high");
    const zai = apply("openai", "glm-5.3-flash", { reasoning_effort: "high" }, "zai");
    expect(zai.thinking).toEqual({ type: "enabled" });
  });
  it("GLM-5.3 always thinks: none clamps to low instead of enable_thinking:false (YAN-742)", () => {
    for (const model of ["glm-5.3-flash", "glm-5.3"]) {
      for (const target of ["openai", "claude"]) {
        const out = apply(target, model, { reasoning_effort: "none" }, "glm");
        expect(out.enable_thinking).toBeUndefined();
        expect(out.thinking).toEqual({ type: "enabled" });
        expect(out.reasoning_effort).toBe("low");
      }
    }
    // Scoped to z.ai: other gateways keep the disable switch.
    const nim = apply("openai", "z-ai/glm-5.3", { reasoning_effort: "none" }, "nvidia");
    expect(nim.enable_thinking).toBe(false);
  });
  it("Kimi K3 clamps medium to high (K3 accepts low/high/max only); other Kimi models keep medium", () => {
    const k3 = apply("openai", "moonshotai/kimi-k3", { reasoning_effort: "medium" }, "nvidia");
    expect(k3.reasoning_effort).toBe("high");
    const k27 = apply("openai", "kimi-k2.6", { reasoning_effort: "medium" }, "kimchi");
    expect(k27.reasoning_effort).toBe("medium");
  });
  it("Kimi on → reasoning_effort", () => {
    const out = apply("openai", "kimi-k2.6", { reasoning_effort: "high" }, "kimi");
    expect(out.reasoning_effort).toBe("high");
  });
  it("Kimi auto → supported reasoning_effort", () => {
    const out = apply("openai", "kimi-k2.7", { reasoning_effort: "auto" }, "kimchi");
    expect(out.reasoning_effort).toBe("high");
  });
  it("Kimi unsupported OpenAI levels → supported reasoning_effort", () => {
    const minimal = apply("openai", "kimi-k2.7", { reasoning_effort: "minimal" }, "kimchi");
    const xhigh = apply("openai", "kimi-k2.7", { reasoning_effort: "xhigh" }, "kimchi");
    expect(minimal.reasoning_effort).toBe("low");
    expect(xhigh.reasoning_effort).toBe("max");
  });
  it("MiniMax M3 → adaptive", () => {
    const out = apply("claude", "MiniMax-M3", { reasoning_effort: "high" }, "minimax");
    expect(out.thinking).toEqual({ type: "adaptive" });
  });
  it("non-reasoning model → strips thinking", () => {
    const out = apply("openai", "gpt-4o", { reasoning_effort: "high" }, "openai");
    expect(out.reasoning_effort).toBeUndefined();
  });
  it("aggregator (siliconflow) GLM model → forced openai reasoning_effort", () => {
    const out = apply("openai", "zai-org/GLM-5", { reasoning_effort: "high" }, "siliconflow");
    expect(out.reasoning_effort).toBe("high");
    expect(out.enable_thinking).toBeUndefined();
  });
  it("suffix overrides body", () => {
    const out = apply("openai", "gpt-5(low)", { reasoning_effort: "high" }, "openai");
    expect(out.reasoning_effort).toBe("low");
  });
  it("openai keeps xhigh for reasoning models", () => {
    const out = apply("openai", "gpt-5.3-codex", { reasoning_effort: "xhigh" }, "codex");
    expect(out.reasoning_effort).toBe("xhigh");
  });
  it.each([
    ["gpt-5.6-sol", "max", "max"],
    ["gpt-5.6-sol", "ultra", "ultra"],
    ["gpt-5.6-terra", "max", "max"],
    ["gpt-5.6-terra", "ultra", "ultra"],
    ["gpt-5.6-luna", "max", "max"],
    ["gpt-5.6-luna", "ultra", "max"],
  ])("normalizes Codex %s effort %s to %s", (model, effort, expected) => {
    const out = apply("openai-responses", model, { reasoning: { effort } }, "codex");
    expect(out.reasoning_effort).toBe(expected);
  });
  it("applies a supported Codex Ultra suffix", () => {
    const out = apply("openai-responses", "gpt-5.6-sol(ultra)", {}, "codex");
    expect(out.reasoning_effort).toBe("ultra");
  });
  it("keeps Codex-only GPT-5.6 levels out of Kiro translation", () => {
    const out = apply("openai", "gpt-5.6-sol", { reasoning_effort: "max" }, "kiro");
    expect(out.reasoning_effort).toBe("xhigh");
  });
  it.each([["gemini-3.5-flash-lite"], ["gemini-3.7-flash"], ["gemini-3-pro"]])(
    "Gemini 3.x model %s (gemini-level) over a custom OpenAI-compatible provider → reasoning_effort, not generationConfig (regression: #3718)",
    (model) => {
      const out = apply("openai", model, { reasoning_effort: "medium" }, "my-custom-gemini-openai");
      expect(out.reasoning_effort).toBe("medium");
      expect(out.generationConfig).toBeUndefined();
      expect(out.thinkingConfig).toBeUndefined();
    },
  );
  it("Gemini 2.5 model (gemini-budget) over a custom OpenAI-compatible provider → reasoning_effort, not generationConfig (regression: #3718)", () => {
    const out = apply(
      "openai",
      "gemini-2.5-flash",
      { reasoning_effort: "high" },
      "my-custom-gemini-openai",
    );
    expect(out.reasoning_effort).toBe("high");
    expect(out.generationConfig).toBeUndefined();
    expect(out.thinkingConfig).toBeUndefined();
  });
  it("Gemini model over its native format (antigravity/gemini-cli/vertex) still gets generationConfig", () => {
    const out = apply(
      "gemini-cli",
      "gemini-3.5-flash-lite",
      { reasoning_effort: "medium" },
      "gemini-cli",
    );
    expect(out.generationConfig.thinkingConfig.thinkingLevel).toBe("medium");
  });
  it("commandcode envelope writes params.reasoning_effort, not wrapper fields", () => {
    const out = apply(
      "commandcode",
      "deepseek/deepseek-v4.1-flash",
      {
        params: { model: "deepseek/deepseek-v4.1-flash", messages: [] },
        reasoning_effort: "high",
      },
      "commandcode",
    );
    expect(out.params.reasoning_effort).toBe("high");
    expect(out.reasoning_effort).toBeUndefined();
    expect(out.thinking).toBeUndefined();
  });
  it("commandcode preserves low effort instead of remapping to high", () => {
    const out = apply(
      "commandcode",
      "deepseek/deepseek-v4.1-flash",
      {
        params: { messages: [] },
        reasoning_effort: "low",
      },
      "commandcode",
    );
    expect(out.params.reasoning_effort).toBe("low");
  });
  it("commandcode preserves max effort", () => {
    const out = apply(
      "commandcode",
      "deepseek/deepseek-v4.1-flash",
      {
        params: { messages: [] },
        reasoning_effort: "max",
      },
      "commandcode",
    );
    expect(out.params.reasoning_effort).toBe("max");
  });
});

describe("extractReasoningText (response shapes)", () => {
  it("reasoning_content (GLM/Qwen/DeepSeek)", () => {
    expect(extractReasoningText({ reasoning_content: "abc" })).toBe("abc");
  });
  it("reasoning fallback", () => {
    expect(extractReasoningText({ reasoning: "xyz" })).toBe("xyz");
  });
  it("reasoning_details[] (MiniMax split)", () => {
    expect(
      extractReasoningText({ reasoning_details: [{ text: "a" }, { content: "b" }, "c"] }),
    ).toBe("abc");
  });
  it("no reasoning → empty", () => {
    expect(extractReasoningText({ content: "hello" })).toBe("");
  });
});
