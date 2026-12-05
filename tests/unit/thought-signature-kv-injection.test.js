import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// open-sse never imports the db: persistence is an injected kv store. Without one
// the cache is RAM-only; with one, writes also reach the kv store.
let store;
beforeEach(async () => {
  vi.resetModules();
  store = await import("../../open-sse/services/thoughtSignatureStore.js");
});
afterEach(() => store.setThoughtSignatureKv(null));

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("thoughtSignatureStore kv injection", () => {
  it("works RAM-only when no kv store is installed", () => {
    store.storeGeminiThoughtSignature("call-ram", "sig-ram", null, "gemini-3");
    expect(store.getGeminiThoughtSignatureSync("call-ram", null, "gemini-3")).toBe("sig-ram");
  });

  it("persists to the installed kv", async () => {
    const rows = new Map();
    store.setThoughtSignatureKv({
      set: async (k, v) => void rows.set(k, v),
      remove: async (k) => void rows.delete(k),
      getAll: async () => Object.fromEntries(rows),
    });
    store.storeGeminiThoughtSignature("call-kv", "sig-kv", null, "gemini-3");
    await tick();
    expect(rows.get("call-kv")).toMatchObject({ signature: "sig-kv", family: "gemini" });
  });
});
