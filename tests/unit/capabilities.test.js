import { describe, expect, it } from "vitest";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";

describe("getCapabilitiesForModel", () => {
  it("reports DeepSeek V4.1-Flash ids as vision-capable without dropping their thinking/context", () => {
    const v41 = {
      vision: true,
      reasoning: true,
      thinkingFormat: "deepseek",
      contextWindow: 1000000,
      maxOutput: 384000,
    };
    expect(getCapabilitiesForModel(undefined, "deepseek-v4.1-flash")).toMatchObject(v41);
    expect(getCapabilitiesForModel("opencode-go", "deepseek-v4.1-flash")).toMatchObject(v41);
    expect(getCapabilitiesForModel("openrouter", "deepseek/deepseek-v4.1-flash")).toMatchObject(
      v41,
    );
    // "deepseek-flash" is the GA id for V4.1-Flash on the DeepSeek API; the pattern it
    // used to fall through to gives it 128K/64K, which the exact entry keeps.
    expect(getCapabilitiesForModel("opencode-go", "deepseek-flash")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "deepseek",
      contextWindow: 128000,
      maxOutput: 64000,
    });
    // the superseded text-only Flash id stays text-only
    expect(getCapabilitiesForModel("opencode-go", "deepseek-v4-flash").vision).toBe(false);
  });
  const claudeSonnet5Expected = {
    contextWindow: 1000000,
    maxOutput: 128000,
    thinkingFormat: "claude-adaptive",
    reasoning: true,
    vision: true,
    search: true,
  };

  const kiroGpt56Expected = {
    contextWindow: 272000,
    maxOutput: 128000,
    thinkingFormat: "openai",
    reasoning: true,
    vision: true,
    search: true,
  };

  it("reports Kiro Claude Opus 5 variants as 1M adaptive-thinking models", () => {
    for (const model of [
      "claude-opus-5",
      "anthropic/claude-opus-5",
      "claude-opus-5-thinking",
      "claude-opus-5-agentic",
      "claude-opus-5-thinking-agentic",
    ]) {
      expect(getCapabilitiesForModel("kiro", model)).toMatchObject(claudeSonnet5Expected);
    }
  });

  it("reports Claude Fable 5.1 as a permanent adaptive-thinking model", () => {
    expect(getCapabilitiesForModel("claude", "claude-fable-5-1")).toMatchObject({
      ...claudeSonnet5Expected,
      thinkingCanDisable: false,
    });
  });

  it("reports Claude Opus 5.5 as a permanent adaptive-thinking model", () => {
    expect(getCapabilitiesForModel("claude", "claude-opus-5-5")).toMatchObject({
      ...claudeSonnet5Expected,
      thinkingCanDisable: false,
    });
  });

  it("Claude 5.x adaptive-only families cannot disable thinking, incl. dated/prefixed ids", () => {
    for (const provider of ["anthropic", "claude"]) {
      for (const family of [
        "claude-sonnet-5-5",
        "claude-opus-5-5",
        "claude-fable-5-1",
        "claude-mythos-5-1",
      ]) {
        for (const id of [family, `anthropic/${family}`, `${family}-20260901`]) {
          expect(getCapabilitiesForModel(provider, id), `${provider}/${id}`).toMatchObject({
            thinkingFormat: "claude-adaptive",
            thinkingCanDisable: false,
            forcedToolChoice: false,
            contextWindow: 1000000,
            maxOutput: 128000,
          });
        }
      }
    }
  });

  it("reports Claude Haiku 5.5 as adaptive and disable-able; Haiku 4.5 stays budget", () => {
    for (const id of ["claude-haiku-5-5", "anthropic/claude-haiku-5-5"]) {
      const caps = getCapabilitiesForModel("anthropic", id);
      expect(caps.thinkingFormat, id).toBe("claude-adaptive");
      expect(caps.thinkingCanDisable, id).toBe(true);
    }
    for (const id of ["claude-haiku-4-5", "claude-haiku-4-5-20251001"]) {
      expect(getCapabilitiesForModel("anthropic", id).thinkingFormat, id).toBe("claude-budget");
    }
  });

  it("third-party anthropic-compatible-* hosts keep budget thinking for Haiku 5.5", () => {
    for (const id of ["claude-haiku-5-5", "vendor/claude-haiku-5-5"]) {
      expect(getCapabilitiesForModel("anthropic-compatible-x", id).thinkingFormat, id).toBe(
        "claude-budget",
      );
    }
  });

  it("flags only verified exact ids as rejecting thinking.type enabled", () => {
    for (const id of [
      "claude-haiku-5-5",
      "claude-opus-4-7",
      "claude-sonnet-5",
      "claude-mythos-5-1",
    ])
      expect(getCapabilitiesForModel("anthropic", id).thinkingEnabledRejected, id).toBe(true);
    for (const id of [
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-4-5",
      "claude-haiku-5-5-20260101",
    ])
      expect(getCapabilitiesForModel("anthropic", id).thinkingEnabledRejected, id).toBe(false);
  });

  it("flags only the adaptive-only 5.x families as fixedSampling", () => {
    for (const id of [
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "claude-fable-5-1",
      "claude-mythos-5-1",
      "anthropic/claude-opus-5-5-20261101",
      "claude-fable-5-1-20260901",
    ])
      expect(getCapabilitiesForModel("anthropic", id).fixedSampling, id).toBe(true);
    for (const id of [
      "claude-sonnet-4-6",
      "claude-opus-4-7",
      "claude-haiku-5-5",
      "claude-sonnet-5",
    ])
      expect(getCapabilitiesForModel("anthropic", id).fixedSampling, id).toBe(false);
  });

  it.each([
    "claude-opus-4-7",
    "claude-opus-4-8",
    "claude-sonnet-5",
    "claude-sonnet-5-5",
    "claude-opus-5",
    "claude-opus-5-5",
    "claude-fable-5-1",
    "claude-mythos-5-1",
    "claude-haiku-5-5",
  ])("reports xhigh for the documented %s capability and dashboard picker", (model) => {
    for (const provider of ["claude", "anthropic"]) {
      expect(getCapabilitiesForModel(provider, `anthropic/${model}`)).toMatchObject({
        thinkingFormat: "claude-adaptive",
        thinkingXhigh: true,
      });
      expect(getThinkingLevels(provider, model)).toContain("xhigh");
    }
  });

  it.each(["claude-opus-4-6", "claude-sonnet-4-6", "claude-fable-5-1-20260901"])(
    "excludes xhigh from adaptive model %s without verified support",
    (model) => {
      expect(getCapabilitiesForModel("anthropic", model).thinkingXhigh).toBe(false);
      expect(getThinkingLevels("anthropic", model)).not.toContain("xhigh");
    },
  );

  it("reports Kiro Claude Opus 4.8 as a 1M context model", () => {
    expect(getCapabilitiesForModel("kiro", "claude-opus-4.8").contextWindow).toBe(1000000);
    expect(getCapabilitiesForModel("kiro", "anthropic/claude-opus-4.8").contextWindow).toBe(
      1000000,
    );
    expect(getCapabilitiesForModel("kiro", "claude-opus-4-8").contextWindow).toBe(1000000);
    expect(getCapabilitiesForModel("kiro", "claude-opus-4.8-thinking").contextWindow).toBe(1000000);
    expect(getCapabilitiesForModel("kiro", "claude-opus-4-8-thinking").contextWindow).toBe(1000000);
  });

  it("reports Kiro Claude Sonnet 5 as a 1M adaptive-thinking model", () => {
    expect(getCapabilitiesForModel("kiro", "claude-sonnet-5")).toMatchObject(claudeSonnet5Expected);
    expect(getCapabilitiesForModel("kiro", "anthropic/claude-sonnet-5")).toMatchObject(
      claudeSonnet5Expected,
    );
    expect(getCapabilitiesForModel("kiro", "claude-sonnet-5-thinking")).toMatchObject(
      claudeSonnet5Expected,
    );
    expect(getCapabilitiesForModel("kiro", "claude-sonnet-5-agentic")).toMatchObject(
      claudeSonnet5Expected,
    );
    expect(getCapabilitiesForModel("kiro", "claude-sonnet-5-thinking-agentic")).toMatchObject(
      claudeSonnet5Expected,
    );
  });

  it("reports Kiro GPT 5.6 models with the Kiro 272k context window", () => {
    expect(getCapabilitiesForModel("kiro", "gpt-5.6-sol")).toMatchObject(kiroGpt56Expected);
    expect(getCapabilitiesForModel("kiro", "openai/gpt-5.6-sol")).toMatchObject(kiroGpt56Expected);
    expect(getCapabilitiesForModel("kiro", "gpt-5.6-terra-thinking")).toMatchObject(
      kiroGpt56Expected,
    );
    expect(getCapabilitiesForModel("kiro", "gpt-5.6-luna-agentic")).toMatchObject(
      kiroGpt56Expected,
    );
    expect(getCapabilitiesForModel("kiro", "gpt-5.6-sol-thinking-agentic")).toMatchObject(
      kiroGpt56Expected,
    );
  });

  it("reports Codex GPT 6.0 Astra as a vision and thinking capable model", () => {
    expect(getCapabilitiesForModel("codex", "gpt-6-astra")).toMatchObject({
      vision: true,
      reasoning: true,
      search: true,
      thinkingFormat: "openai",
      contextWindow: 272000,
      maxOutput: 128000,
    });
  });

  it("CommandCode v4.1-flash is vision + effort capable", () => {
    expect(getCapabilitiesForModel("commandcode", "deepseek/deepseek-v4.1-flash")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "commandcode",
      thinkingEffortSupported: true,
    });
  });

  it("CommandCode MiniMax-M3 is vision capable", () => {
    expect(getCapabilitiesForModel("commandcode", "MiniMaxAI/MiniMax-M3").vision).toBe(true);
  });

  it("CommandCode text-only DeepSeek V4 Flash stays non-vision", () => {
    expect(getCapabilitiesForModel("commandcode", "deepseek/deepseek-v4-flash").vision).toBe(false);
    expect(getCapabilitiesForModel("commandcode", "deepseek/deepseek-v4-flash")).toMatchObject({
      reasoning: true,
      thinkingFormat: "commandcode",
      thinkingEffortSupported: true,
    });
  });
});
