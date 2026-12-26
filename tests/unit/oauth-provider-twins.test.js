// YAN-3745: cline/clinepass and codebuddy-cn/intl share one factory per pair.
// These pin what must stay different between the twins.
import { afterEach, describe, expect, it, vi } from "vitest";
import cline from "../../src/lib/oauth/providers/cline.js";
import clinepass from "../../src/lib/oauth/providers/clinepass.js";
import codebuddyCn from "../../src/lib/oauth/providers/codebuddy-cn.js";
import codebuddyIntl from "../../src/lib/oauth/providers/codebuddy-intl.js";
import {
  CLINE_CONFIG,
  CLINEPASS_CONFIG,
  CODEBUDDY_CONFIG,
  CODEBUDDY_INTL_CONFIG,
} from "../../src/lib/oauth/constants/oauth.js";

const stubFetch = (...responses) => {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["Cline", cline, CLINE_CONFIG, CLINE_CONFIG.tokenExchangeUrl],
  ["ClinePass", clinepass, CLINEPASS_CONFIG, CLINEPASS_CONFIG.tokenUrl],
])("%s", (label, provider, config, tokenUrl) => {
  it("exchanges a non-embedded code at its own token URL and labels errors", async () => {
    expect(tokenUrl).toMatch(/^https:/);
    expect(provider.config).toBe(config);
    const fetchMock = stubFetch(new Response("nope", { status: 400 }));
    await expect(provider.exchangeToken(config, "code", "http://localhost/cb")).rejects.toThrow(
      `${label} token exchange failed: nope`,
    );
    expect(fetchMock.mock.calls[0][0]).toBe(tokenUrl);
  });

  it("decodes tokens embedded in the code without a request", async () => {
    const fetchMock = stubFetch();
    const code = Buffer.from(JSON.stringify({ accessToken: "a", refreshToken: "r" })).toString(
      "base64",
    );
    const tokens = await provider.exchangeToken(config, code, "http://localhost/cb");
    expect(tokens).toMatchObject({ access_token: "a", refresh_token: "r" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe.each([
  ["CodeBuddy", codebuddyCn, CODEBUDDY_CONFIG, "copilot.tencent.com"],
  ["CodeBuddy Intl", codebuddyIntl, CODEBUDDY_INTL_CONFIG, "www.codebuddy.ai"],
])("%s", (label, provider, config, domain) => {
  it("sends its own X-Domain on the state and poll requests", async () => {
    expect(provider.config).toBe(config);
    const fetchMock = stubFetch(
      Response.json({ code: 0, data: { state: "s 1", authUrl: "https://auth" } }),
      Response.json({ code: 11217 }),
    );
    const device = await provider.requestDeviceCode(config);
    expect(device).toMatchObject({ device_code: "s 1", verification_uri: "https://auth" });
    const polled = await provider.pollToken(config, device.device_code);
    expect(polled).toEqual({ ok: true, data: { error: "authorization_pending" } });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${config.stateUrl}?platform=${config.platform}`,
      `${config.tokenUrl}?state=s%201`,
    ]);
    for (const [, init] of fetchMock.mock.calls) expect(init.headers["X-Domain"]).toBe(domain);
  });

  it("labels state errors", async () => {
    stubFetch(new Response("down", { status: 500 }), Response.json({ code: 1, msg: "bad" }));
    await expect(provider.requestDeviceCode(config)).rejects.toThrow(
      `${label} state request failed: down`,
    );
    await expect(provider.requestDeviceCode(config)).rejects.toThrow(`${label} state error: bad`);
  });
});
