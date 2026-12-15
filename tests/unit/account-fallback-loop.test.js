import { beforeEach, describe, expect, it, vi } from "vitest";

// YAN-3493: the shared account-fallback loop used by the non-chat handlers.

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  releaseGrantReservation: vi.fn(),
}));

vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
}));

vi.mock("@/sse/services/grantRateLimiter.js", async (importOriginal) => ({
  ...(await importOriginal()),
  releaseGrantReservation: mocks.releaseGrantReservation,
}));

const { withAccountFallback } = await import("@/sse/services/accountFallbackLoop.js");

const acct = (id, extra = {}) => ({ connectionId: id, connectionName: id, ...extra });

describe("withAccountFallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true });
  });

  it("returns the attempt's response on success", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce(acct("a"));
    const ok = new Response("ok");
    const res = await withAccountFallback({
      provider: "p",
      model: "m",
      attempt: async () => ({ success: true, response: ok }),
    });
    expect(res).toBe(ok);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it("marks a failed account, releases its grant, and retries the next one", async () => {
    mocks.getProviderCredentials
      .mockResolvedValueOnce(acct("a", { grantReservation: "r1", grantId: "g1" }))
      .mockResolvedValueOnce(acct("b"));
    const ok = new Response("ok");
    const attempt = vi
      .fn()
      .mockResolvedValueOnce({ success: false, status: 429, error: "slow down" })
      .mockResolvedValueOnce({ success: true, response: ok });

    const res = await withAccountFallback({ provider: "p", model: "m", attempt });

    expect(res).toBe(ok);
    expect(mocks.releaseGrantReservation).toHaveBeenCalledWith("r1");
    expect(mocks.markAccountUnavailable).toHaveBeenCalledWith(
      "a",
      429,
      "slow down",
      "p",
      "m",
      null,
      { grantId: "g1" },
    );
    const excluded = mocks.getProviderCredentials.mock.calls[1][1];
    expect([...excluded]).toEqual(["a"]);
  });

  it("stores markError instead of error when given", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce(acct("a"));
    mocks.markAccountUnavailable.mockResolvedValueOnce({ shouldFallback: false });
    await withAccountFallback({
      provider: "p",
      model: "m",
      attempt: async () => ({
        success: false,
        status: 401,
        error: "key sk-1",
        markError: "key ***",
      }),
    });
    expect(mocks.markAccountUnavailable.mock.calls[0][2]).toBe("key ***");
  });

  it("returns the terminal failure response when fallback is not allowed", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce(acct("a"));
    const failed = new Response("bad", { status: 400 });
    const res = await withAccountFallback({
      provider: "p",
      model: "m",
      canFallback: () => false,
      attempt: async () => ({ success: false, status: 400, error: "bad", response: failed }),
    });
    expect(res).toBe(failed);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
  });

  it("returns 400 when the provider has no credentials", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce(null);
    const res = await withAccountFallback({ provider: "p", model: "m", attempt: vi.fn() });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("No credentials for provider: p");
  });

  it("returns the last upstream error once every account has failed", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce(acct("a")).mockResolvedValueOnce(null);
    const res = await withAccountFallback({
      provider: "p",
      model: "m",
      attempt: async () => ({ success: false, status: 502, error: "upstream down" }),
    });
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("upstream down");
  });

  it("maps all-rate-limited to an unavailable response with the label", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce({
      allRateLimited: true,
      lastError: "quota",
      lastErrorCode: 429,
      retryAfter: new Date(Date.now() + 60_000).toISOString(),
      retryAfterHuman: "1m",
    });
    const res = await withAccountFallback({
      provider: "p",
      model: "m",
      label: "p-label",
      attempt: vi.fn(),
    });
    expect(res.status).toBe(429);
    expect(await res.text()).toContain("[p-label] quota");
  });

  it("maps an all-flagged provider to the 503 re-auth response", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce({
      allRateLimited: true,
      reauthRequired: { provider: "p", count: 1 },
    });
    const res = await withAccountFallback({ provider: "p", model: "m", attempt: vi.fn() });
    expect(res.status).toBe(503);
  });

  it("reuses the fallback provider's credentials and locks under it", async () => {
    mocks.getProviderCredentials.mockResolvedValueOnce(null).mockResolvedValueOnce(acct("chat"));
    mocks.markAccountUnavailable.mockResolvedValueOnce({ shouldFallback: false });
    const attempt = vi.fn(async () => ({ success: false, status: 500, error: "x" }));
    await withAccountFallback({
      provider: "p-search",
      model: "websearch:p-search",
      fallbackProvider: "p",
      attempt,
    });
    expect(mocks.getProviderCredentials.mock.calls[1][0]).toBe("p");
    expect(attempt.mock.calls[0][1]).toEqual({ credentialProvider: "p" });
    expect(mocks.markAccountUnavailable.mock.calls[0][3]).toBe("p");
    expect(mocks.markAccountUnavailable.mock.calls[0][4]).toBe("websearch:p-search");
  });
});
