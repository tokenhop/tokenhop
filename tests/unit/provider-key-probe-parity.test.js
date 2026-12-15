// YAN-3492: "add connection" (/api/providers/validate) and "re-test"
// (/api/providers/[id]/test) share one key probe, so for every provider they
// send the same upstream request and reach the same verdict.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  json: vi.fn((body, init) => ({ status: init?.status || 200, body })),
  connection: null,
}));

vi.mock("next/server", () => ({ NextResponse: { json: mocks.json } }));

vi.mock("@/lib/db/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getProviderNodeByIdUnscoped: vi.fn(),
  getProviderConnectionByIdUnscoped: vi.fn(async () => mocks.connection),
  updateProviderConnectionUnscoped: vi.fn(async () => {}),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));

// Providers that used to carry their own probe in both routes and drifted.
const PROVIDERS = [
  ["anthropic", {}],
  ["glm", {}],
  ["glm-cn", {}],
  ["kimi", {}],
  ["minimax", {}],
  ["alicode-intl", {}],
  ["volcengine-ark", {}],
  ["openai", {}],
  ["gemini", {}],
  ["openrouter", {}],
  ["deepseek", {}],
  ["xai", {}],
  ["blackbox", {}],
  ["opencode-go", {}],
  ["xiaomi-tokenplan", {}],
  ["deepgram", {}],
  ["commandcode", {}],
  ["qoder", {}],
  ["clinepass", {}],
  ["cloudflare-ai", { accountId: "acct-1" }],
  ["azure", { azureEndpoint: "https://res.openai.azure.com", deployment: "d1" }],
  ["grok-web", {}],
  ["perplexity-web", {}],
];

const KEY = "pt-parity-test-key";

function stripVolatile(init = {}) {
  const { signal: _signal, ...rest } = init;
  const headers = { ...(rest.headers || {}) };
  for (const h of ["x-xai-request-id", "traceparent", "x-session-id"]) delete headers[h];
  let body = rest.body;
  if (typeof body === "string") {
    body = body.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>");
  }
  return { ...rest, headers, body };
}

describe.each([401, 200])("add vs re-test parity (upstream %i)", (status) => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => ({
      status,
      ok: status === 200,
      json: async () => ({ user: {} }),
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(PROVIDERS)("%s", async (provider, providerSpecificData) => {
    const { POST } = await import("../../src/app/api/providers/validate/route.js");
    const added = await POST(
      new Request("https://tokenhop.local/api/providers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, apiKey: KEY, providerSpecificData }),
      }),
    );
    const addCalls = fetchMock.mock.calls.map(([url, init]) => [String(url), stripVolatile(init)]);

    fetchMock.mockClear();
    mocks.connection = {
      id: "c1",
      provider,
      authType: "apikey",
      apiKey: KEY,
      providerSpecificData,
    };
    const { testSingleConnection } = await import(
      "../../src/app/api/providers/[id]/test/testUtils.js"
    );
    const retested = await testSingleConnection("c1");
    const testCalls = fetchMock.mock.calls.map(([url, init]) => [String(url), stripVolatile(init)]);

    expect(addCalls.length).toBeGreaterThan(0);
    expect(testCalls).toEqual(addCalls);
    expect(retested.valid).toBe(added.body.valid);
    expect(retested.error).toBe(added.body.error);
  });
});

describe("qoder personal access token", () => {
  it("rejects a token without the pt- prefix without calling upstream", async () => {
    const { probeProviderKey } = await import("@/lib/providerKeyProbes.js");
    const fetchImpl = vi.fn();
    const result = await probeProviderKey({ provider: "qoder", apiKey: "abc123" }, fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.valid).toBe(false);
  });
});
