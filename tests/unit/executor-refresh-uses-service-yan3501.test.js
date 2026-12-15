// YAN-3501: executors no longer carry their own OAuth refresh requests. The
// reactive 401/403 refresh goes through services/tokenRefresh, the same code
// the proactive refresh uses, so a fix to a refresh request lands once.
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Google OAuth clients come from env (kept out of source control) and are
// read at module load: set test values before the executors import them.
vi.hoisted(() => {
  process.env.GEMINI_OAUTH_CLIENT_ID = "test-gemini-client";
  process.env.GEMINI_OAUTH_CLIENT_SECRET = "test-gemini-secret";
  process.env.ANTIGRAVITY_OAUTH_CLIENT_ID = "test-antigravity-client";
  process.env.ANTIGRAVITY_OAUTH_CLIENT_SECRET = "test-antigravity-secret";
});

const { proxyAwareFetchMock } = vi.hoisted(() => ({ proxyAwareFetchMock: vi.fn() }));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: vi.fn(),
  proxyAwareFetch: proxyAwareFetchMock,
}));

const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
const { AntigravityExecutor } = await import("../../open-sse/executors/antigravity.js");
const { GeminiCLIExecutor } = await import("../../open-sse/executors/gemini-cli.js");
const { OAUTH_ENDPOINTS } = await import("../../open-sse/config/appConstants.js");
const { PROVIDERS } = await import("../../open-sse/config/providers.js");

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PROXY = { connectionProxyEnabled: true, connectionProxyUrl: "http://p.example:8080" };

describe("executor refresh delegates to the token-refresh service (YAN-3501)", () => {
  beforeEach(() => {
    proxyAwareFetchMock.mockReset();
    proxyAwareFetchMock.mockImplementation(async () =>
      jsonResponse({ access_token: "at-new", refresh_token: "rt-new", expires_in: 3600 }),
    );
  });

  it("claude: JSON refresh grant to the Anthropic token URL, proxy forwarded", async () => {
    const result = await new DefaultExecutor("claude").refreshCredentials(
      { refreshToken: "rt-claude-3501" },
      null,
      PROXY,
    );

    expect(result).toMatchObject({
      accessToken: "at-new",
      refreshToken: "rt-new",
      expiresIn: 3600,
    });
    const [url, init, proxy] = proxyAwareFetchMock.mock.calls[0];
    expect(url).toBe(OAUTH_ENDPOINTS.anthropic.token);
    expect(proxy).toBe(PROXY);
    expect(JSON.parse(init.body)).toEqual({
      grant_type: "refresh_token",
      refresh_token: "rt-claude-3501",
      client_id: PROVIDERS.claude.clientId,
    });
  });

  it("gemini: Google form grant with the provider's client id and secret", async () => {
    const result = await new DefaultExecutor("gemini").refreshCredentials(
      { refreshToken: "rt-gemini-3501" },
      null,
      PROXY,
    );

    expect(result?.accessToken).toBe("at-new");
    const [url, init] = proxyAwareFetchMock.mock.calls[0];
    expect(url).toBe(OAUTH_ENDPOINTS.google.token);
    const params = new URLSearchParams(init.body);
    expect(params.get("client_id")).toBe(PROVIDERS.gemini.clientId);
    expect(params.get("client_secret")).toBe(PROVIDERS.gemini.clientSecret);
    expect(params.get("refresh_token")).toBe("rt-gemini-3501");
  });

  it("cline: concurrent refreshes of one token share a single upstream request", async () => {
    proxyAwareFetchMock.mockImplementation(async () =>
      jsonResponse({ data: { accessToken: "cline-at", refreshToken: "cline-rt" } }),
    );
    const executor = new DefaultExecutor("cline");
    const creds = { refreshToken: "rt-cline-3501" };

    const [a, b] = await Promise.all([
      executor.refreshCredentials(creds, null),
      executor.refreshCredentials(creds, null),
    ]);

    expect(proxyAwareFetchMock).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetchMock.mock.calls[0][0]).toBe(PROVIDERS.cline.refreshUrl);
    expect(a?.accessToken).toBe("cline-at");
    expect(b?.accessToken).toBe("cline-at");
  });

  it("a failed refresh returns null instead of throwing", async () => {
    proxyAwareFetchMock.mockImplementation(async () => jsonResponse({ error: "nope" }, 500));
    const result = await new DefaultExecutor("iflow").refreshCredentials(
      { refreshToken: "rt-iflow-3501" },
      null,
    );
    expect(result).toBeNull();
  });

  it("unmapped providers and credentials without a refresh token make no request", async () => {
    expect(
      await new DefaultExecutor("openai").refreshCredentials({ refreshToken: "rt-x" }, null),
    ).toBeNull();
    expect(
      await new DefaultExecutor("claude").refreshCredentials({ apiKey: "sk" }, null),
    ).toBeNull();
    expect(await new DefaultExecutor("claude").refreshCredentials(null, null)).toBeNull();
    expect(proxyAwareFetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["antigravity", AntigravityExecutor],
    ["gemini-cli", GeminiCLIExecutor],
  ])("%s keeps projectId on the refreshed credentials", async (provider, Executor) => {
    const result = await new Executor().refreshCredentials(
      { refreshToken: `rt-${provider}-3501`, projectId: "proj-1" },
      null,
      PROXY,
    );

    expect(result).toMatchObject({ accessToken: "at-new", projectId: "proj-1" });
    const [url, init, proxy] = proxyAwareFetchMock.mock.calls[0];
    expect(url).toBe(OAUTH_ENDPOINTS.google.token);
    expect(proxy).toBe(PROXY);
    expect(new URLSearchParams(init.body).get("client_id")).toBe(PROVIDERS[provider].clientId);
  });
});
