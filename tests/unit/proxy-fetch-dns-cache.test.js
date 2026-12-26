// YAN-3652: proxyFetch DNS_CACHE evicts expired entries on write and enforces an LRU cap.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dnsMocks = vi.hoisted(() => ({
  resolve4: vi.fn((_host, cb) => cb(null, ["198.51.100.1"])),
}));

vi.mock("dns", () => {
  class Resolver {
    setServers() {}
    resolve4(host, cb) {
      dnsMocks.resolve4(host, cb);
    }
  }
  return { default: { Resolver }, Resolver };
});

import { MEMORY_CONFIG } from "../../open-sse/config/runtimeConfig.js";
import { __test__ as proxyFetchTest } from "../../open-sse/utils/proxyFetch.js";

const { DNS_CACHE, resolveRealIP } = proxyFetchTest;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
  dnsMocks.resolve4.mockClear();
  DNS_CACHE.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("proxyFetch DNS_CACHE eviction", () => {
  it("caches resolved IPs within TTL and sweeps expired entries on write", async () => {
    expect(await resolveRealIP("a.example.com")).toBe("198.51.100.1");
    expect(await resolveRealIP("a.example.com")).toBe("198.51.100.1");
    expect(dnsMocks.resolve4).toHaveBeenCalledTimes(1);
    expect(DNS_CACHE.size).toBe(1);

    vi.advanceTimersByTime(MEMORY_CONFIG.dnsCacheTtlMs + 1);
    expect(await resolveRealIP("b.example.com")).toBe("198.51.100.1");

    expect(DNS_CACHE.size).toBe(1);
    expect(DNS_CACHE.has("a.example.com")).toBe(false);
    expect(DNS_CACHE.has("b.example.com")).toBe(true);
  });

  it("enforces MEMORY_CONFIG.dnsCacheMaxSize LRU cap", async () => {
    const cap = MEMORY_CONFIG.dnsCacheMaxSize;
    for (let i = 0; i < cap + 5; i++) {
      await resolveRealIP(`host-${i}.example.com`);
    }

    expect(DNS_CACHE.size).toBe(cap);
    expect(DNS_CACHE.has("host-0.example.com")).toBe(false);
    expect(DNS_CACHE.has(`host-${cap + 4}.example.com`)).toBe(true);
  });

  it("drops an expired entry on read even if DNS resolution fails", async () => {
    await resolveRealIP("flaky.example.com");
    expect(DNS_CACHE.size).toBe(1);

    vi.advanceTimersByTime(MEMORY_CONFIG.dnsCacheTtlMs + 1);
    dnsMocks.resolve4.mockImplementationOnce((_host, cb) => cb(new Error("SERVFAIL")));
    expect(await resolveRealIP("flaky.example.com")).toBeNull();
    expect(DNS_CACHE.size).toBe(0);
  });
});
