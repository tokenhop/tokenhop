// YAN-3932: antigravity and gemini-cli share one Google OAuth factory.
// Pins the shared requests and what must stay different between the two.
import { afterEach, describe, expect, it, vi } from "vitest";
import antigravity from "../../src/lib/oauth/providers/antigravity.js";
import geminiCli from "../../src/lib/oauth/providers/gemini-cli.js";
import { ANTIGRAVITY_CONFIG, GEMINI_CONFIG } from "../../src/lib/oauth/constants/oauth.js";

const REDIRECT = "http://localhost/cb";

afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["antigravity", antigravity, ANTIGRAVITY_CONFIG, "ANTIGRAVITY_OAUTH_CLIENT_ID"],
  ["gemini-cli", geminiCli, GEMINI_CONFIG, "GEMINI_OAUTH_CLIENT_ID"],
])("%s", (_name, provider, baseConfig, missingVar) => {
  const config = { ...baseConfig, clientId: "client", clientSecret: "secret" };

  it("keeps its own config and names its own missing env vars", () => {
    expect(provider.config).toBe(baseConfig);
    expect(provider.flowType).toBe("authorization_code");
    expect(provider.prepareConfig(config)).toBe(config);
    expect(() => provider.prepareConfig({})).toThrow(missingVar);
  });

  it("builds the consent URL", () => {
    const url = new URL(provider.buildAuthUrl(config, REDIRECT, "st"));
    expect(`${url.origin}${url.pathname}`).toBe(config.authorizeUrl);
    expect([...url.searchParams]).toEqual([
      ["client_id", "client"],
      ["response_type", "code"],
      ["redirect_uri", REDIRECT],
      ["scope", config.scopes.join(" ")],
      ["state", "st"],
      ["access_type", "offline"],
      ["prompt", "consent"],
    ]);
  });

  it("exchanges the code and surfaces upstream errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: "a" }))
      .mockResolvedValueOnce(new Response("nope", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await provider.exchangeToken(config, "code", REDIRECT)).toEqual({ access_token: "a" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(config.tokenUrl);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    });
    expect([...init.body]).toEqual([
      ["grant_type", "authorization_code"],
      ["client_id", "client"],
      ["client_secret", "secret"],
      ["code", "code"],
      ["redirect_uri", REDIRECT],
    ]);
    await expect(provider.exchangeToken(config, "code", REDIRECT)).rejects.toThrow(
      "Token exchange failed: nope",
    );
  });

  it("maps tokens, adding planTier only when a tier is known", () => {
    const tokens = { access_token: "a", refresh_token: "r", expires_in: 1, scope: "s" };
    const base = { accessToken: "a", refreshToken: "r", expiresIn: 1, scope: "s" };
    expect(
      provider.mapTokens(tokens, {
        userInfo: { email: "e@example.com" },
        projectId: "p",
        tierId: " Pro-Tier ",
      }),
    ).toEqual({
      ...base,
      email: "e@example.com",
      projectId: "p",
      providerSpecificData: { planTier: "pro-tier" },
    });
    expect(provider.mapTokens(tokens, { tierId: null })).not.toHaveProperty("providerSpecificData");
  });
});

it("each provider keeps its own postExchange requests", async () => {
  const run = async (provider) => {
    const fetchMock = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    await provider.postExchange({ access_token: "a" });
    return fetchMock.mock.calls;
  };
  const ag = await run(antigravity);
  expect(ag[0][1].headers["x-request-source"]).toBe("local");
  expect(ag[1][0]).toBe(ANTIGRAVITY_CONFIG.loadCodeAssistEndpoint);
  expect(JSON.parse(ag[1][1].body)).not.toHaveProperty("mode");
  const gc = await run(geminiCli);
  expect(gc[0][1].headers).toEqual({ Authorization: "Bearer a" });
  expect(gc[1][0]).toBe("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist");
  expect(JSON.parse(gc[1][1].body).mode).toBe(1);
});
