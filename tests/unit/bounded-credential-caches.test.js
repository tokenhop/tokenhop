// YAN-3652: credential-keyed caches use boundedMap with expiry sweep on write
// and hashed keys so rotated OAuth tokens / API keys never accumulate in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { boundedMap, hashCacheKey } from "../../open-sse/utils/boundedMap.js";
import { getClaudeUsage, __test__ as claudeTest } from "../../open-sse/services/usage/claude.js";
import {
  getMetaCodeUsage,
  __test__ as metaCodeTest,
} from "../../open-sse/services/usage/meta-code.js";
import {
  fetchElevenLabsVoices,
  __test__ as elevenlabsTest,
} from "../../open-sse/handlers/ttsProviders/elevenlabs.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

const CLAUDE_OK = {
  five_hour: { utilization: 25, resets_at: "2026-12-26T10:00:00Z" },
  seven_day: { utilization: 40, resets_at: "2026-12-31T00:00:00Z" },
};

const META_MINT = {
  api_key: "LLM|1|abc",
  is_subs_active: true,
  subs_tier_name: "Muse Code Everyday",
  subs_usage: {
    window: { used_percent: 12, resets_at: 1790275673 },
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
  vi.mocked(proxyAwareFetch).mockReset();
  claudeTest.usageCache.clear();
  claudeTest.usageInflight.clear();
  claudeTest.oauthCooldown.clear();
  metaCodeTest.cache.clear();
  elevenlabsTest.voicesCache.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("boundedMap expiry sweep and hashCacheKey", () => {
  it("sweeps expired entries on write before applying the LRU cap", () => {
    const m = boundedMap(2, { isExpired: (v, now) => v.expiresAt <= now });
    const now = Date.now();
    m.set("expired", { value: 1, expiresAt: now + 1000 });
    m.set("live", { value: 2, expiresAt: now + 10_000 });

    vi.advanceTimersByTime(2000);
    // Writing a new entry sweeps "expired" first, so "live" is NOT evicted.
    m.set("fresh", { value: 3, expiresAt: Date.now() + 10_000 });

    expect(m.size).toBe(2);
    expect(m.peek("expired")).toBeUndefined();
    expect(m.get("live")).toMatchObject({ value: 2 });
    expect(m.get("fresh")).toMatchObject({ value: 3 });
  });

  it("evicts expired entries on get while peek leaves them intact", () => {
    const m = boundedMap(4, { isExpired: (v, now) => v.expiresAt <= now });
    m.set("k", { value: "old", expiresAt: Date.now() + 500 });
    vi.advanceTimersByTime(500);

    expect(m.peek("k")).toMatchObject({ value: "old" });
    expect(m.get("k")).toBeUndefined();
    expect(m.size).toBe(0);
  });

  it("handles zero, negative, non-finite, and non-numeric caps safely, and floors fractional caps", () => {
    for (const invalidCap of [0, -1, Number.NaN, undefined, Number.POSITIVE_INFINITY, "5"]) {
      const m = boundedMap(invalidCap);
      m.set("a", 1);
      expect(m.size, `cap=${String(invalidCap)}`).toBe(0);
    }

    const frac = boundedMap(2.9);
    frac.set("a", 1);
    frac.set("b", 2);
    expect(frac.get("a")).toBe(1); // promotes "a"; "b" is now coldest
    frac.set("c", 3);
    expect(frac.size).toBe(2);
    expect(frac.has("a")).toBe(true);
    expect(frac.has("b")).toBe(false);
    expect(frac.has("c")).toBe(true);
  });

  it("hashCacheKey produces a deterministic SHA-256 hex digest without the raw secret", () => {
    const secret = "sk-ant-oat01-super-secret-token";
    const h1 = hashCacheKey(secret);
    const h2 = hashCacheKey(secret);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).not.toContain(secret);
  });
});

describe("Claude usageCache and oauthCooldown eviction", () => {
  it("sweeps expired usageCache entries on write and never retains raw tokens as keys", async () => {
    vi.mocked(proxyAwareFetch).mockImplementation(async () => json(CLAUDE_OK));

    const tok1 = "sk-ant-oat01-rotated-1";
    const tok2 = "sk-ant-oat01-rotated-2";

    const first = await getClaudeUsage(tok1);
    expect(first.quotas["session (5h)"].used).toBe(25);
    expect(claudeTest.usageCache.size).toBe(1);
    expect(claudeTest.usageCache.has(tok1)).toBe(false);
    expect(claudeTest.usageCache.has(hashCacheKey(tok1))).toBe(true);

    // Hit cache within TTL (no second fetch)
    await getClaudeUsage(tok1);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);

    // Expire tok1 past stale retention, then write tok2 -> tok1 must be swept on write
    vi.advanceTimersByTime(claudeTest.USAGE_STALE_TTL_MS + 1);
    await getClaudeUsage(tok2);

    expect(claudeTest.usageCache.size).toBe(1);
    expect(claudeTest.usageCache.has(hashCacheKey(tok1))).toBe(false);
    expect(claudeTest.usageCache.has(hashCacheKey(tok2))).toBe(true);
  });

  it("enforces LRU cap on usageCache across rotated tokens within TTL", async () => {
    vi.mocked(proxyAwareFetch).mockImplementation(async () => json(CLAUDE_OK));
    const cap = claudeTest.USAGE_CACHE_MAX_SIZE;

    for (let i = 0; i < cap; i++) {
      await getClaudeUsage(`tok-${i}`);
    }
    // Fresh hit promotes tok-0 so tok-1 becomes the coldest entry
    await getClaudeUsage("tok-0");
    await getClaudeUsage(`tok-${cap}`);

    expect(claudeTest.usageCache.size).toBe(cap);
    expect(claudeTest.usageCache.has(hashCacheKey("tok-0"))).toBe(true);
    expect(claudeTest.usageCache.has(hashCacheKey("tok-1"))).toBe(false);
    expect(claudeTest.usageCache.has(hashCacheKey(`tok-${cap}`))).toBe(true);
  });

  it("deduplicates concurrent in-flight usage fetches even when result cache overflows", async () => {
    let resolveFirst;
    const firstPending = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    vi.mocked(proxyAwareFetch).mockImplementation(async (_url, opts) => {
      if (opts?.headers?.Authorization === "Bearer sk-ant-oat01-inflight-1") return firstPending;
      return json(CLAUDE_OK);
    });

    const tok1 = "sk-ant-oat01-inflight-1";
    const p1 = getClaudeUsage(tok1);
    expect(claudeTest.usageInflight.has(hashCacheKey(tok1))).toBe(true);

    // Fill usageCache beyond capacity while tok1 is still pending
    for (let i = 0; i < claudeTest.USAGE_CACHE_MAX_SIZE + 5; i++) {
      await getClaudeUsage(`other-tok-${i}`);
    }
    expect(claudeTest.usageCache.size).toBe(claudeTest.USAGE_CACHE_MAX_SIZE);
    expect(claudeTest.usageInflight.has(hashCacheKey(tok1))).toBe(true);

    const callsBeforeDedup = vi.mocked(proxyAwareFetch).mock.calls.length;
    const p2 = getClaudeUsage(tok1);
    expect(vi.mocked(proxyAwareFetch).mock.calls.length).toBe(callsBeforeDedup);

    resolveFirst(json(CLAUDE_OK));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(r1.quotas["session (5h)"].used).toBe(25);
    expect(claudeTest.usageInflight.has(hashCacheKey(tok1))).toBe(false);
  });

  it("prevents an older overlapping forced fetch from overwriting a newer cached result", async () => {
    let resolveOld;
    let resolveNew;
    vi.mocked(proxyAwareFetch)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveNew = resolve;
        }),
      );

    const tok = "sk-ant-oat01-overlap";
    const oldReq = getClaudeUsage(tok, null, { force: true });
    const newReq = getClaudeUsage(tok, null, { force: true });

    // Newer request completes first, then older request finishes later
    resolveNew(
      json({ ...CLAUDE_OK, five_hour: { utilization: 77, resets_at: "2026-12-26T10:00:00Z" } }),
    );
    await newReq;
    resolveOld(
      json({ ...CLAUDE_OK, five_hour: { utilization: 11, resets_at: "2026-12-26T10:00:00Z" } }),
    );
    await oldReq;

    const cached = await getClaudeUsage(tok);
    expect(cached.quotas["session (5h)"].used).toBe(77);
  });

  it("preserves stale fallback across other tokens' writes without sticking in-flight promises", async () => {
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(json(CLAUDE_OK));
    const tokA = "sk-ant-oat01-stale-a";
    const tokB = "sk-ant-oat01-stale-b";
    const good = await getClaudeUsage(tokA);
    expect(good.quotas["session (5h)"].used).toBe(25);

    // Past fresh TTL (5m) but within stale retention (1h); tokB writes to usageCache
    vi.advanceTimersByTime(claudeTest.USAGE_CACHE_TTL_MS + 1);
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(json(CLAUDE_OK));
    await getClaudeUsage(tokB);

    // Soft failure for tokA: OAuth returns 500, legacy settings returns 403
    vi.mocked(proxyAwareFetch)
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json({}, 403));

    const fallback = await getClaudeUsage(tokA);
    expect(fallback).toEqual(good);
    // Settled failed request must not remain in usageInflight
    expect(claudeTest.usageInflight.has(hashCacheKey(tokA))).toBe(false);

    // Next call retries upstream instead of returning a stuck promise
    vi.mocked(proxyAwareFetch).mockResolvedValueOnce(
      json({ ...CLAUDE_OK, five_hour: { utilization: 60, resets_at: "2026-12-26T10:00:00Z" } }),
    );
    const refreshed = await getClaudeUsage(tokA);
    expect(refreshed.quotas["session (5h)"].used).toBe(60);
  });

  it("sweeps expired oauthCooldown entries on write, caps size, and hashes keys", async () => {
    // 429 on OAuth usage endpoint + 403 on legacy fallback
    vi.mocked(proxyAwareFetch).mockImplementation(async (url) =>
      String(url).includes("oauth") ? json({}, 429) : json({}, 403),
    );

    const tok1 = "sk-ant-oat01-429-a";
    const tok2 = "sk-ant-oat01-429-b";
    await getClaudeUsage(tok1);

    expect(claudeTest.oauthCooldown.size).toBe(1);
    expect(claudeTest.oauthCooldown.has(tok1)).toBe(false);
    expect(claudeTest.oauthCooldown.has(hashCacheKey(tok1))).toBe(true);

    // While cooling down, OAuth endpoint is skipped and only legacy is called
    vi.mocked(proxyAwareFetch).mockClear();
    await getClaudeUsage(tok1, null, { force: true });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(proxyAwareFetch).mock.calls[0][0])).not.toContain("oauth");

    // Advance past cooldown; writing tok2 sweeps expired tok1
    vi.advanceTimersByTime(claudeTest.OAUTH_429_COOLDOWN_MS + 1);
    await getClaudeUsage(tok2);
    expect(claudeTest.oauthCooldown.size).toBe(1);
    expect(claudeTest.oauthCooldown.has(hashCacheKey(tok1))).toBe(false);
    expect(claudeTest.oauthCooldown.has(hashCacheKey(tok2))).toBe(true);

    // Enforce LRU cap
    const cap = claudeTest.OAUTH_COOLDOWN_MAX_SIZE;
    for (let i = 0; i < cap + 3; i++) {
      await getClaudeUsage(`cool-${i}`);
    }
    expect(claudeTest.oauthCooldown.size).toBe(cap);
    expect(claudeTest.oauthCooldown.has(hashCacheKey(tok2))).toBe(false);
  });
});

describe("Meta Code usage cache eviction", () => {
  it("sweeps expired entries on write, caps size, and hashes dcaToken keys", async () => {
    vi.mocked(proxyAwareFetch).mockImplementation(async () => json(META_MINT));

    await getMetaCodeUsage("dca:first");
    expect(metaCodeTest.cache.size).toBe(1);
    expect(metaCodeTest.cache.has("dca:first")).toBe(false);
    expect(metaCodeTest.cache.has(hashCacheKey("dca:first"))).toBe(true);

    vi.advanceTimersByTime(metaCodeTest.CACHE_TTL_MS + 1);
    await getMetaCodeUsage("dca:second");
    expect(metaCodeTest.cache.size).toBe(1);
    expect(metaCodeTest.cache.has(hashCacheKey("dca:first"))).toBe(false);
    expect(metaCodeTest.cache.has(hashCacheKey("dca:second"))).toBe(true);

    const cap = metaCodeTest.CACHE_MAX_SIZE;
    for (let i = 0; i < cap + 5; i++) {
      await getMetaCodeUsage(`dca:tok-${i}`);
    }
    expect(metaCodeTest.cache.size).toBe(cap);
    expect(metaCodeTest.cache.has(hashCacheKey("dca:second"))).toBe(false);
    expect(metaCodeTest.cache.has(hashCacheKey(`dca:tok-${cap + 4}`))).toBe(true);
  });
});

describe("ElevenLabs _voicesCache eviction", () => {
  it("sweeps expired entries on write, caps size, and hashes API keys", async () => {
    vi.mocked(proxyAwareFetch).mockImplementation(async () =>
      json({ voices: [{ voice_id: "v1", name: "Rachel", labels: { language: "en" } }] }),
    );

    const key1 = "xi-secret-key-1";
    const key2 = "xi-secret-key-2";
    const voices = await fetchElevenLabsVoices(key1);
    expect(voices).toHaveLength(1);
    expect(elevenlabsTest.voicesCache.size).toBe(1);
    expect(elevenlabsTest.voicesCache.has(key1)).toBe(false);
    expect(elevenlabsTest.voicesCache.has(hashCacheKey(key1))).toBe(true);

    // Cached hit within 24h TTL
    await fetchElevenLabsVoices(key1);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);

    // Expire key1, then fetch key2 -> key1 swept on write
    vi.advanceTimersByTime(elevenlabsTest.VOICES_TTL + 1);
    await fetchElevenLabsVoices(key2);
    expect(elevenlabsTest.voicesCache.size).toBe(1);
    expect(elevenlabsTest.voicesCache.has(hashCacheKey(key1))).toBe(false);
    expect(elevenlabsTest.voicesCache.has(hashCacheKey(key2))).toBe(true);

    // Enforce LRU cap
    const cap = elevenlabsTest.VOICES_CACHE_MAX_SIZE;
    for (let i = 0; i < cap + 4; i++) {
      await fetchElevenLabsVoices(`xi-key-${i}`);
    }
    expect(elevenlabsTest.voicesCache.size).toBe(cap);
    expect(elevenlabsTest.voicesCache.has(hashCacheKey(key2))).toBe(false);
    expect(elevenlabsTest.voicesCache.has(hashCacheKey(`xi-key-${cap + 3}`))).toBe(true);
  });
});
