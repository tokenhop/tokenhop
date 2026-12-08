import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  proxyAwareFetch: vi.fn(),
  getProviderConnectionByIdUnscoped: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  refreshAndUpdateCredentials: vi.fn(),
  getCodexRateLimitResetCredits: vi.fn(),
  consumeCodexRateLimitResetCredit: vi.fn(),
  clearQuotaOwnedLocks: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: mocks.proxyAwareFetch,
}));

vi.mock("open-sse/index.js", () => ({}));

vi.mock("@/lib/db/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getProviderConnectionByIdUnscoped: mocks.getProviderConnectionByIdUnscoped,
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));

vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({
  refreshAndUpdateCredentials: mocks.refreshAndUpdateCredentials,
}));

vi.mock("open-sse/services/usage.js", () => ({
  getCodexRateLimitResetCredits: mocks.getCodexRateLimitResetCredits,
  consumeCodexRateLimitResetCredit: mocks.consumeCodexRateLimitResetCredit,
}));

vi.mock("@/sse/services/quotaLockRelease.js", () => ({
  clearQuotaOwnedLocks: mocks.clearQuotaOwnedLocks,
}));

describe("Codex reset credits", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.resolveConnectionProxyConfig.mockResolvedValue({});
  });

  it("returns normalized reset credit expiry details", async () => {
    mocks.proxyAwareFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        available_count: 2,
        credits: [
          {
            status: "available",
            granted_at: "2026-06-18T00:25:18Z",
            expires_at: "2026-07-18T00:25:18Z",
          },
          {
            status: "redeemed",
            granted_at: "bad-date",
            expires_at: null,
          },
        ],
      }),
    });

    const { getCodexRateLimitResetCredits } = await import(
      "../../open-sse/services/usage/codex.js"
    );
    const result = await getCodexRateLimitResetCredits(
      "token",
      { strictProxy: false },
      { workspaceId: "acct_123" },
    );

    expect(mocks.proxyAwareFetch).toHaveBeenCalledWith(
      expect.stringContaining("/rate-limit-reset-credits"),
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer token",
          "ChatGPT-Account-ID": "acct_123",
        }),
      }),
      { strictProxy: false },
    );
    expect(result).toEqual({
      availableCount: 2,
      credits: [
        {
          status: "available",
          grantedAt: "2026-06-18T00:25:18.000Z",
          expiresAt: "2026-07-18T00:25:18.000Z",
        },
        {
          status: "redeemed",
          grantedAt: null,
          expiresAt: null,
        },
      ],
    });
  });

  it("surfaces structured upstream errors as readable messages", async () => {
    mocks.proxyAwareFetch.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: { message: "Reset credits are unavailable for this account" } }),
    });

    const { getCodexRateLimitResetCredits } = await import(
      "../../open-sse/services/usage/codex.js"
    );
    await expect(getCodexRateLimitResetCredits("token")).rejects.toThrow(
      "Reset credits are unavailable for this account",
    );
  });

  it("GET refreshes OAuth credentials before returning reset credit details", async () => {
    const connection = {
      id: "conn_1",
      provider: "codex",
      authType: "oauth",
      accessToken: "old-token",
      refreshToken: "refresh-token",
      providerSpecificData: { workspaceId: "acct_123" },
    };
    const refreshedConnection = { ...connection, accessToken: "new-token" };
    const resetCredits = {
      availableCount: 1,
      credits: [
        {
          status: "available",
          grantedAt: "2026-06-18T00:25:18.000Z",
          expiresAt: "2026-07-18T00:25:18.000Z",
        },
      ],
    };
    mocks.getProviderConnectionByIdUnscoped.mockResolvedValue(connection);
    mocks.resolveConnectionProxyConfig.mockResolvedValue({
      connectionProxyEnabled: true,
      connectionProxyUrl: "http://proxy.local",
    });
    mocks.refreshAndUpdateCredentials.mockResolvedValue({ connection: refreshedConnection });
    mocks.getCodexRateLimitResetCredits.mockResolvedValue(resetCredits);

    const { GET } = await import(
      "../../src/app/api/usage/[connectionId]/codex-reset-credits/route.js"
    );
    const response = await GET(
      new Request("http://localhost/api/usage/conn_1/codex-reset-credits"),
      {
        params: Promise.resolve({ connectionId: "conn_1" }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(resetCredits);
    expect(mocks.refreshAndUpdateCredentials).toHaveBeenCalledWith(
      connection,
      false,
      expect.objectContaining({
        connectionProxyEnabled: true,
        connectionProxyUrl: "http://proxy.local",
        strictProxy: false,
      }),
    );
    expect(mocks.getCodexRateLimitResetCredits).toHaveBeenCalledWith(
      "new-token",
      expect.objectContaining({
        connectionProxyEnabled: true,
        connectionProxyUrl: "http://proxy.local",
        strictProxy: false,
      }),
      { workspaceId: "acct_123" },
    );
  });

  it("GET force-refreshes OAuth credentials when reset credit fetch reports expired auth", async () => {
    const connection = {
      id: "conn_1",
      provider: "codex",
      authType: "oauth",
      accessToken: "old-token",
      refreshToken: "refresh-token",
      providerSpecificData: {},
    };
    const refreshedConnection = { ...connection, accessToken: "new-token" };
    const forcedConnection = { ...connection, accessToken: "forced-token" };
    const resetCredits = { availableCount: 0, credits: [] };
    mocks.getProviderConnectionByIdUnscoped.mockResolvedValue(connection);
    mocks.refreshAndUpdateCredentials
      .mockResolvedValueOnce({ connection: refreshedConnection })
      .mockResolvedValueOnce({ connection: forcedConnection });
    mocks.getCodexRateLimitResetCredits
      .mockRejectedValueOnce(new Error("Unauthorized 401"))
      .mockResolvedValueOnce(resetCredits);

    const { GET } = await import(
      "../../src/app/api/usage/[connectionId]/codex-reset-credits/route.js"
    );
    const response = await GET(
      new Request("http://localhost/api/usage/conn_1/codex-reset-credits"),
      {
        params: Promise.resolve({ connectionId: "conn_1" }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(resetCredits);
    expect(mocks.refreshAndUpdateCredentials).toHaveBeenNthCalledWith(
      1,
      connection,
      false,
      expect.any(Object),
    );
    expect(mocks.refreshAndUpdateCredentials).toHaveBeenNthCalledWith(
      2,
      refreshedConnection,
      true,
      expect.any(Object),
    );
    expect(mocks.getCodexRateLimitResetCredits).toHaveBeenNthCalledWith(
      2,
      "forced-token",
      expect.any(Object),
      {},
    );
  });

  it("POST returns 409 when there are no reset credits to consume", async () => {
    mocks.getProviderConnectionByIdUnscoped.mockResolvedValue({
      id: "conn_1",
      provider: "codex",
      authType: "access_token",
      accessToken: "token",
      providerSpecificData: {},
    });
    mocks.consumeCodexRateLimitResetCredit.mockResolvedValue({
      ok: false,
      noCredit: true,
      status: 200,
      code: "no_credit",
      windowsReset: 0,
    });

    const { POST } = await import(
      "../../src/app/api/usage/[connectionId]/codex-reset-credits/route.js"
    );
    const response = await POST(
      new Request("http://localhost/api/usage/conn_1/codex-reset-credits", { method: "POST" }),
      {
        params: Promise.resolve({ connectionId: "conn_1" }),
      },
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "no_credit",
      reset: false,
      windows_reset: 0,
      message: "No Codex reset credits available.",
    });
    expect(mocks.consumeCodexRateLimitResetCredit).toHaveBeenCalledWith(
      "token",
      expect.any(String),
      expect.objectContaining({ strictProxy: false }),
    );
  });

  it("POST clears quota-owned locks after a successful reset-credit spend", async () => {
    mocks.getProviderConnectionByIdUnscoped.mockResolvedValue({
      id: "conn_1",
      provider: "codex",
      authType: "access_token",
      accessToken: "token",
      providerSpecificData: {},
    });
    let consumeStartedAt;
    mocks.consumeCodexRateLimitResetCredit.mockImplementation(async () => {
      consumeStartedAt = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ok: true, status: 200, code: "reset", windowsReset: 2 };
    });
    mocks.proxyAwareFetch.mockResolvedValueOnce(
      Response.json({
        rate_limit: {
          primary_window: { used_percent: 0, limit_window_seconds: 18000 },
          secondary_window: { used_percent: 0, limit_window_seconds: 604800 },
        },
        spark_rate_limit: { primary_window: { used_percent: 100 } },
      }),
    );

    const { POST } = await import(
      "../../src/app/api/usage/[connectionId]/codex-reset-credits/route.js"
    );
    const before = Date.now();
    const response = await POST(
      new Request("http://localhost/api/usage/conn_1/codex-reset-credits", { method: "POST" }),
      { params: Promise.resolve({ connectionId: "conn_1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.clearQuotaOwnedLocks).toHaveBeenCalledTimes(1);
    const [id, opts] = mocks.clearQuotaOwnedLocks.mock.calls[0];
    expect(id).toBe("conn_1");
    expect(opts.windows).toEqual([
      { kind: "5h", usedFraction: 0 },
      { kind: "7d", usedFraction: 0 },
    ]);
    expect(opts.readings).toEqual(
      new Map([
        ["session", 0],
        ["weekly", 0],
      ]),
    );
    expect(opts.before).toBeGreaterThanOrEqual(before);
    // Captured before the spend: a lock written during/after the spend survives.
    expect(opts.before).toBeLessThanOrEqual(consumeStartedAt);
  });

  it("POST returns the successful spend when the usage probe cannot verify headroom", async () => {
    mocks.getProviderConnectionByIdUnscoped.mockResolvedValue({
      id: "conn_1",
      provider: "codex",
      authType: "access_token",
      accessToken: "token",
      providerSpecificData: {},
    });
    mocks.consumeCodexRateLimitResetCredit.mockResolvedValue({
      ok: true,
      status: 200,
      code: "reset",
      windowsReset: 1,
    });
    mocks.proxyAwareFetch.mockResolvedValueOnce(
      Response.json({
        rate_limit: { primary_window: { limit_window_seconds: 18000 } },
      }),
    );

    const { POST } = await import(
      "../../src/app/api/usage/[connectionId]/codex-reset-credits/route.js"
    );
    const response = await POST(
      new Request("http://localhost/api/usage/conn_1/codex-reset-credits", { method: "POST" }),
      { params: Promise.resolve({ connectionId: "conn_1" }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ reset: true, windows_reset: 1 });
    expect(mocks.clearQuotaOwnedLocks).not.toHaveBeenCalled();
  });

  it("POST leaves locks alone when no credit was spent", async () => {
    mocks.getProviderConnectionByIdUnscoped.mockResolvedValue({
      id: "conn_1",
      provider: "codex",
      authType: "access_token",
      accessToken: "token",
      providerSpecificData: {},
    });
    mocks.consumeCodexRateLimitResetCredit.mockResolvedValue({
      ok: false,
      noCredit: true,
      status: 200,
      code: "no_credit",
      windowsReset: 0,
    });
    const { POST } = await import(
      "../../src/app/api/usage/[connectionId]/codex-reset-credits/route.js"
    );
    await POST(
      new Request("http://localhost/api/usage/conn_1/codex-reset-credits", { method: "POST" }),
      { params: Promise.resolve({ connectionId: "conn_1" }) },
    );
    expect(mocks.clearQuotaOwnedLocks).not.toHaveBeenCalled();
  });
});
