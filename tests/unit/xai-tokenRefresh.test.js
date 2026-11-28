import { describe, it, expect, vi } from "vitest";

// We can't easily import the open-sse switch logic without real PROVIDERS config,
// so verify the wrapper function shape directly via dynamic import.

describe("xai/token-refresh wrapper", () => {
  it("refreshXaiToken module loads without throwing", async () => {
    // Just verify the file imports cleanly. The actual wrapper is internal.
    const mod = await import("../../open-sse/services/tokenRefresh.js");
    expect(typeof mod.refreshTokenByProvider).toBe("function");
    expect(typeof mod.formatProviderCredentials).toBe("function");
  });

  it("formatProviderCredentials returns Bearer-shape for xai", async () => {
    const mod = await import("../../open-sse/services/tokenRefresh.js");
    const out = mod.formatProviderCredentials(
      "xai",
      { apiKey: "k", accessToken: "t", refreshToken: "r" },
      null,
    );
    expect(out).toEqual({ apiKey: "k", accessToken: "t" });
  });

  it("refreshTokenByProvider returns null when refreshToken missing", async () => {
    const mod = await import("../../open-sse/services/tokenRefresh.js");
    const out = await mod.refreshTokenByProvider("xai", { refreshToken: "" }, null);
    expect(out).toBeNull();
  });

  it("refreshTokenByProvider returns expiresIn for refreshed xai tokens", async () => {
    vi.resetModules();
    const proxyAwareFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: "new-access",
        refresh_token: "old-refresh-rotated",
        expires_in: 900,
        id_token: "id-token",
      }),
    }));
    vi.doMock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
      ...(await importOriginal()),
      proxyAwareFetch,
    }));

    const mod = await import("../../open-sse/services/tokenRefresh.js");
    const out = await mod.refreshTokenByProvider("xai", { refreshToken: "old-refresh" }, null);

    expect(out).toEqual({
      accessToken: "new-access",
      refreshToken: "old-refresh-rotated",
      expiresIn: 900,
      idToken: "id-token",
    });
    expect(out).not.toHaveProperty("expiresAt");
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe("https://auth.x.ai/oauth2/token");
    expect(init.body.get("grant_type")).toBe("refresh_token");
    expect(init.body.get("client_id")).toBe("b1a00492-073a-47ea-816f-4c329264a828");
    expect(init.body.get("refresh_token")).toBe("old-refresh");

    vi.doUnmock("../../open-sse/utils/proxyFetch.js");
    vi.resetModules();
  });
});
