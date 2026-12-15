// The CodeBuddy usage handler serves both codebuddy-cn and codebuddy-intl.
// Its messages must name the provider the connection belongs to (the
// registry display name), not always "CodeBuddy CN" (YAN-3515).
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import REGISTRY from "../../open-sse/providers/registry/index.js";

const displayName = (id) => REGISTRY.find((e) => e.id === id).display.name;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const usage = (provider) => getUsageForProvider({ provider, accessToken: "tok" });

describe.each(["codebuddy-cn", "codebuddy-intl"])("CodeBuddy usage messages (%s)", (provider) => {
  const name = displayName(provider);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("names the provider on an expired credential", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({}, 401));
    const { message } = await usage(provider);
    expect(message).toBe(`${name} credential invalid or expired.`);
  });

  it("names the provider on an HTTP error", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({}, 500));
    const { message } = await usage(provider);
    expect(message).toBe(`${name} quota API error (500).`);
  });

  it("names the provider on an API error code", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ code: 7, msg: "nope" }));
    const { message } = await usage(provider);
    expect(message).toBe(`${name} quota error: nope`);
  });

  it("names the provider when no credit package exists", async () => {
    proxyAwareFetch.mockResolvedValueOnce(
      jsonResponse({ code: 0, data: { Response: { Data: { Accounts: [] } } } }),
    );
    const { message } = await usage(provider);
    expect(message).toBe(`${name} connected. No credit package found.`);
  });

  it("names the provider when the request throws", async () => {
    proxyAwareFetch.mockRejectedValueOnce(new Error("boom"));
    const { message } = await usage(provider);
    expect(message).toBe(`${name} error: boom`);
  });

  it("names the provider when no credential is set", async () => {
    const { message } = await getUsageForProvider({ provider });
    expect(message).toBe(`${name} credential not available.`);
  });
});

it("CN and Intl display names differ", () => {
  expect(displayName("codebuddy-cn")).not.toBe(displayName("codebuddy-intl"));
});
