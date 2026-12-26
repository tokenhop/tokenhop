import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Same-brand providers may share one mark (regional / product aliases of a
// single vendor). Different brands must never share a file: YAN-3728 shipped
// Deepgram with Anthropic's logo, Hyperbolic with OpenRouter's, and
// AssemblyAI with OpenAI's because the PNGs were byte-identical copies.
// Add a group here only when every id in it is the same brand.
const SAME_BRAND_GROUPS = [
  ["alicode", "alicode-intl", "alims-intl", "alitp-intl"],
  ["cline", "clinepass"],
  ["codebuddy-cn", "codebuddy-intl"],
  ["copilot", "github"],
  ["gemini", "nanobanana"],
  ["glm", "glm-cn"],
  ["grok-cli", "grok-web", "xai"],
  ["kimi", "kimi-coding"],
  ["local-device", "selfhosted-embedding", "selfhosted-stt", "selfhosted-tts"],
  ["minimax", "minimax-cn"],
  ["ollama", "ollama-local"],
  ["opencode", "opencode-go"],
  ["perplexity", "perplexity-agent", "perplexity-web"],
  ["vercel", "vercel-ai-gateway"],
  ["vertex", "vertex-partner"],
  ["xiaomi-mimo", "xiaomi-tokenplan"],
];

function duplicateGroups(dir, ext) {
  const byHash = new Map();
  for (const name of readdirSync(new URL(dir, import.meta.url))) {
    if (!name.endsWith(ext)) continue;
    const bytes = readFileSync(new URL(`${dir}${name}`, import.meta.url));
    const hash = createHash("sha256").update(bytes).digest("hex");
    const id = name.slice(0, -ext.length);
    byHash.set(hash, [...(byHash.get(hash) ?? []), id]);
  }
  return [...byHash.values()].filter((ids) => ids.length > 1);
}

function isSameBrand(ids) {
  return SAME_BRAND_GROUPS.some((group) => ids.every((id) => group.includes(id)));
}

describe("provider logos", () => {
  it.each([
    ["../../assets/providers/", ".png"],
    ["../../public/providers/", ".webp"],
  ])("no two different-brand logos share a hash in %s", (dir, ext) => {
    const offenders = duplicateGroups(dir, ext).filter((ids) => !isSameBrand(ids));
    expect(offenders).toEqual([]);
  });

  it("every source PNG has a generated WebP and vice versa", () => {
    const pngs = readdirSync(new URL("../../assets/providers/", import.meta.url))
      .filter((name) => name.endsWith(".png"))
      .map((name) => name.slice(0, -".png".length))
      .sort();
    const webps = readdirSync(new URL("../../public/providers/", import.meta.url))
      .filter((name) => name.endsWith(".webp"))
      .map((name) => name.slice(0, -".webp".length))
      .sort();
    expect(webps).toEqual(pngs);
  });
});
