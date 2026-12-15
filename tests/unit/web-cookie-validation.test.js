/**
 * grok-web & perplexity-web cookie probes, through the shared probeProviderKey
 * used by both the add-time validator and the saved-connection re-test.
 *
 * Covers:
 *  - Cookie prefix stripping (sso=, __Secure-next-auth.session-token=)
 *  - grok-web: 401/403 → invalid; 200/400/429 → valid (Cloudflare-bypass probe)
 *  - perplexity-web: session read; no user → expired
 *  - Required browser-fingerprint headers sent to Grok
 */

import { describe, it, expect, vi } from "vitest";
import { probeProviderKey } from "@/lib/providerKeyProbes.js";

const probe = (provider, apiKey, fetchImpl) => probeProviderKey({ provider, apiKey }, fetchImpl);
const respond = (status, body = null) =>
  vi.fn().mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => body });

describe("grok-web validation", () => {
  it.each([200, 400, 429])("a %i response means the cookie was accepted", async (status) => {
    const result = await probe("grok-web", "test-token", respond(status));
    expect(result).toEqual({ valid: true, error: null });
  });

  it.each([401, 403])("a %i response is an invalid cookie", async (status) => {
    const result = await probe("grok-web", "bad-token", respond(status));
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Invalid SSO cookie");
  });

  it.each(["sso=abc123", "abc123"])("sends sso=abc123 for %s", async (apiKey) => {
    const fetchImpl = respond(200);
    await probe("grok-web", apiKey, fetchImpl);
    expect(fetchImpl.mock.calls[0][1].headers.Cookie).toBe("sso=abc123");
  });

  it("POSTs to /rest/app-chat/conversations/new with Cloudflare-bypass headers", async () => {
    const fetchImpl = respond(200);
    await probe("grok-web", "token", fetchImpl);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://grok.com/rest/app-chat/conversations/new");
    expect(init.method).toBe("POST");
    expect(init.headers.Origin).toBe("https://grok.com");
    expect(init.headers.Referer).toBe("https://grok.com/");
    expect(init.headers["User-Agent"]).toContain("Chrome");
    expect(init.headers["x-statsig-id"]).toBeTruthy();
    expect(init.headers["x-xai-request-id"]).toBeTruthy();
    expect(init.headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
  });
});

describe("perplexity-web validation", () => {
  it("a session with a user is valid", async () => {
    const result = await probe("perplexity-web", "test-token", respond(200, { user: { id: 1 } }));
    expect(result).toEqual({ valid: true, error: null });
  });

  it("a session without a user is expired", async () => {
    const result = await probe("perplexity-web", "test-token", respond(200, {}));
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Session expired");
  });

  it.each([401, 403])("a %i response is an invalid cookie", async (status) => {
    const result = await probe("perplexity-web", "bad-token", respond(status));
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Invalid session cookie");
  });

  it.each(["__Secure-next-auth.session-token=xyz789", "xyz789"])(
    "sends the session cookie for %s",
    async (apiKey) => {
      const fetchImpl = respond(200, { user: {} });
      await probe("perplexity-web", apiKey, fetchImpl);
      expect(fetchImpl.mock.calls[0][1].headers.Cookie).toBe(
        "__Secure-next-auth.session-token=xyz789",
      );
    },
  );

  it("reads the session instead of spending a query", async () => {
    const fetchImpl = respond(200, { user: {} });
    await probe("perplexity-web", "token", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://www.perplexity.ai/api/auth/session",
      expect.objectContaining({ method: "GET" }),
    );
  });
});
