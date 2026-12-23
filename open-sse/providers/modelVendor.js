/**
 * Model vendor: the company that made a model, whichever provider serves it
 * (YAN-2469). `openrouter/anthropic/claude-x`, `github/claude-x` and
 * `anthropic/claude-x` are all Anthropic models.
 *
 * Providers do not report a vendor, so it is read from the model id. Callers use it
 * to keep a conversation with one vendor, so anything uncertain is unknown (null)
 * rather than guessed.
 */

import { resolveProviderAlias } from "../services/model.js";

/** Model name (last path segment, lowercase) → vendor. First match wins. */
const NAME_VENDORS = [
  // Released by NVIDIA on another vendor's base model, so checked before that base.
  // Mistral publishes its own `mistral-nemotron`.
  [/^(?!mistral-).*nemotron/, "nvidia"],
  [/sonar/, "perplexity"], // includes the Llama-based `llama-3.1-sonar-*`
  [/^claude/, "anthropic"],
  // Not GPT-J, GPT-NeoX or GPT4All, which other organizations made.
  [/^(gpt(?!4all|-j|-neo)|chatgpt|codex|o[134])(?![a-z])/, "openai"],
  [/^(gemini|gemma)/, "google"],
  [/^deepseek/, "deepseek"],
  [/^(qwen|qwq)/, "qwen"],
  [/^kimi/, "moonshot"],
  [/^(glm|zai)(?![a-z])/, "zai"],
  [/^minimax/, "minimax"],
  [/^(llama|muse-spark)/, "meta"],
  [/^grok/, "xai"],
  [/^(mistral|mixtral|ministral|magistral|codestral|devstral|pixtral)/, "mistral"],
  [/^mimo-/, "xiaomi"],
  [/^command-[ar]/, "cohere"],
  [/^(hunyuan|hy\d)/, "tencent"],
  [/^(doubao|seed-)/, "bytedance"],
  [/^step-/, "stepfun"],
  [/^kat-coder/, "kwaipilot"],
  [/^laguna/, "poolside"],
  [/^hermes/, "nousresearch"],
];

/** Vendor segment of an aggregator id (`<vendor>/<model>`) → vendor. */
const SEGMENT_VENDORS = new Map(
  Object.entries({
    anthropic: "anthropic",
    openai: "openai",
    google: "google",
    deepseek: "deepseek",
    "deepseek-ai": "deepseek",
    qwen: "qwen",
    alibaba: "qwen",
    moonshotai: "moonshot",
    zai: "zai",
    "z-ai": "zai",
    "zai-org": "zai",
    minimax: "minimax",
    minimaxai: "minimax",
    meta: "meta",
    "meta-llama": "meta",
    "x-ai": "xai",
    xai: "xai",
    mistral: "mistral",
    mistralai: "mistral",
    xiaomi: "xiaomi",
    nvidia: "nvidia",
    cohere: "cohere",
    tencent: "tencent",
    bytedance: "bytedance",
    "bytedance-seed": "bytedance",
    stepfun: "stepfun",
    "stepfun-ai": "stepfun",
    kwaipilot: "kwaipilot",
    poolside: "poolside",
    nousresearch: "nousresearch",
  }),
);

/**
 * Paths that name a host or reseller, not a vendor (`cline-pass/glm-5.2`): the model
 * name decides.
 */
const HOST_PATHS = new Set(["cline-pass", "perplexity", "accounts/fireworks/models"]);

/**
 * Fine-tunes that keep their base model's name but come from someone else
 * (`llama-3.1-lumimaid-8b`). Not exhaustive: an unlisted one without a vendor segment
 * counts as its base model's vendor.
 */
const THIRD_PARTY_DERIVATIVE = /lumimaid|tulu|chimera|uncensored|abliterated|dolphin|llava/;

/**
 * Providers that serve only their own models, for ids whose name says nothing
 * (`kimi/k3`). Providers that also host other vendors' models must not be listed.
 */
const FIRST_PARTY_PROVIDERS = new Map(
  Object.entries({
    anthropic: "anthropic",
    claude: "anthropic",
    openai: "openai",
    codex: "openai",
    gemini: "google",
    "gemini-cli": "google",
    deepseek: "deepseek",
    kimi: "moonshot",
    glm: "zai",
    "glm-cn": "zai",
    minimax: "minimax",
    "minimax-cn": "minimax",
    xai: "xai",
    "grok-cli": "xai",
    "grok-web": "xai",
    mistral: "mistral",
    cohere: "cohere",
    "xiaomi-mimo": "xiaomi",
    "meta-code": "meta",
  }),
);

/**
 * Vendor of a `provider/model` string, or null when it cannot be told: an opaque id
 * (`qoder/auto`), a vendor segment that is not listed (another company's fine-tune) or
 * contradicts the name, or a bare name (a combo or a user alias, whatever it is called).
 * @param {string | null | undefined} modelStr
 * @returns {string | null}
 */
export function getModelVendor(modelStr) {
  if (typeof modelStr !== "string") return null;
  const [provider, ...path] = modelStr.split("/");
  const name = path.pop()?.toLowerCase();
  if (!name || THIRD_PARTY_DERIVATIVE.test(name)) return null;

  const byName = NAME_VENDORS.find(([re]) => re.test(name))?.[1] ?? null;
  if (!path.length) {
    return byName ?? FIRST_PARTY_PROVIDERS.get(resolveProviderAlias(provider)) ?? null;
  }
  if (HOST_PATHS.has(path.join("/").toLowerCase())) return byName;
  const bySegment = SEGMENT_VENDORS.get(path.at(-1).toLowerCase()) ?? null;
  return byName && byName !== bySegment ? null : bySegment;
}

/** Whether both models are known to come from the same vendor. Unknown never matches. */
export function isSameModelVendor(a, b) {
  const vendor = getModelVendor(a);
  return vendor !== null && vendor === getModelVendor(b);
}
