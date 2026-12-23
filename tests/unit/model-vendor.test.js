import { describe, expect, it } from "vitest";
import { getModelVendor, isSameModelVendor } from "../../open-sse/providers/modelVendor.js";

describe("getModelVendor", () => {
  it.each([
    // Direct APIs and subscriptions, by id and by alias
    ["anthropic/claude-sonnet-5-5", "anthropic"],
    ["cc/claude-opus-5", "anthropic"],
    ["cx/gpt-5.5", "openai"],
    ["openai/o3", "openai"],
    ["gemini/gemma-4-31b-it", "google"],
    ["deepseek/deepseek-chat", "deepseek"],
    ["glm/glm-4.6v", "zai"],
    // One provider serving many vendors
    ["github/claude-sonnet-4.6", "anthropic"],
    ["github/gemini-2.5-pro", "google"],
    ["openrouter/anthropic/claude-opus-4.7", "anthropic"],
    ["openrouter/openai/gpt-5.4", "openai"],
    ["openrouter/x-ai/grok-4", "xai"],
    ["cloudflare-ai/@cf/meta/llama-3.1-8b-instruct-awq", "meta"],
    ["fireworks/accounts/fireworks/models/qwen3-235b-a22b", "qwen"],
    ["nvidia/minimaxai/minimax-m3", "minimax"],
    ["ollama/gpt-oss:120b", "openai"],
    ["volcengine-ark/DeepSeek-V4-Pro", "deepseek"],
    // Vendor spelled differently per host
    ["siliconflow/zai-org/GLM-5.1", "zai"],
    ["nvidia/z-ai/glm-5.2", "zai"],
    ["cerebras/zai-glm-4.7", "zai"],
    ["venice/zai-org-glm-5", "zai"],
    // A reseller in the vendor slot does not hide the maker
    ["clinepass/cline-pass/glm-5.2", "zai"],
    ["perplexity-agent/perplexity/kimi-k2.7-code", "moonshot"],
    ["vercel-ai-gateway/alibaba/qwen3-max", "qwen"],
    ["vercel-ai-gateway/zai/glm-4.6v", "zai"],
    ["vercel-ai-gateway/mistral/pixtral-12b", "mistral"],
    // Custom endpoint with a recognizable model name
    ["my-node/claude-sonnet-4.6", "anthropic"],
    // Vendor slot decides when the name is not in the table
    ["openrouter/mistralai/some-new-model", "mistral"],
    // Opaque id on the vendor's own provider
    ["kimi/k3", "moonshot"],
    ["cx/codex-auto-review", "openai"],
    // Derived models belong to whoever released them
    ["cloudflare-ai/@cf/deepseek-ai/deepseek-r1-distill-qwen-32b", "deepseek"],
    ["openrouter/nvidia/llama-3.1-nemotron-70b-instruct", "nvidia"],
    ["openrouter/perplexity/llama-3.1-sonar-large-128k-online", "perplexity"],
    ["my-node/mistral-nemotron", "mistral"],
    ["hyperbolic/NousResearch/Hermes-3-Llama-3.1-70B", "nousresearch"],
  ])("%s is made by %s", (model, vendor) => {
    expect(getModelVendor(model)).toBe(vendor);
  });

  it.each([
    ["qoder/auto"],
    ["kilo-gateway/kilo-auto/free"],
    ["bazaarlink/auto:free"],
    ["openrouter/openrouter/auto"],
    ["my-node/in-house-7b"],
    ["k3-host/k3"], // opaque id away from its vendor's own provider
    ["perplexity-web/pplx-sonnet"],
    ["morph/morph-qwen35-397b"],
    // Vendor slot and name disagree (e.g. "openai/" used as a protocol prefix)
    ["my-node/openai/claude-sonnet-4.6"],
    // Another company's fine-tune of a known base model
    ["openrouter/neversleep/llama-3.1-lumimaid-8b"],
    ["openrouter/allenai/llama-3.1-tulu-3-405b"],
    ["openrouter/tngtech/deepseek-r1t2-chimera"],
    ["my-node/llama-3.1-lumimaid-8b"],
    ["my-node/llama-3.1-tulu-3-405b"],
    ["ollama/llama2-uncensored"],
    ["fireworks/accounts/acme/models/llama-3.1-custom"],
    // Look like OpenAI models, made by others
    ["my-node/gpt-j-6b"],
    ["my-node/gpt-neox-20b"],
    ["ollama/gpt4all"],
    // Bare names are combos or aliases, whatever they are called
    ["claude-best"],
    ["gpt-5.5"],
    [""],
    [null],
    [undefined],
  ])("%s has no known vendor", (model) => {
    expect(getModelVendor(model)).toBeNull();
  });

  it("ignores inherited object keys", () => {
    expect(getModelVendor("constructor/toString")).toBeNull();
    expect(getModelVendor("p/constructor/x")).toBeNull();
  });
});

describe("isSameModelVendor", () => {
  it("matches one maker across providers", () => {
    expect(isSameModelVendor("anthropic/claude-opus-5", "openrouter/anthropic/claude-x")).toBe(
      true,
    );
  });
  it("rejects two makers on one provider", () => {
    expect(isSameModelVendor("openrouter/openai/gpt-5.4", "openrouter/anthropic/claude-x")).toBe(
      false,
    );
  });
  it("never matches two unknown vendors", () => {
    expect(isSameModelVendor("qoder/auto", "qoder/lite")).toBe(false);
    expect(isSameModelVendor("qoder/auto", "qoder/auto")).toBe(false);
  });
});
