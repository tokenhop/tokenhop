// YAN-3730: both bulk-import routes run on one helper, and neither trusts a
// caller-supplied expiry beyond the access token's own JWT `exp`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccountsInput } from "@/app/(dashboard)/dashboard/providers/[id]/parseAccountsInput";

const NOW = Date.parse("2026-08-01T12:00:00.000Z");
const HOUR = 3600 * 1000;
const iso = (ms) => new Date(NOW + ms).toISOString();
const fakeJwt = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
const jwtExpiringIn = (ms, extra = {}) =>
  fakeJwt({ exp: Math.floor((NOW + ms) / 1000), iat: Math.floor(NOW / 1000), ...extra });

const { createIn, oauthScope } = vi.hoisted(() => ({ createIn: vi.fn(), oauthScope: vi.fn() }));
vi.mock("@/lib/oauth/scope", () => ({ createIn, oauthScope }));

const { POST: codexPost } = await import("@/app/api/oauth/codex/bulk-import/route.js");
const { POST: grokPost } = await import("@/app/api/oauth/grok-cli/bulk-import/route.js");

const send = (post, body) =>
  post(
    new Request("http://x/bulk-import", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
const createdWith = (call = 0) => createIn.mock.calls[call][1];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  oauthScope.mockReset().mockResolvedValue(null);
  createIn.mockReset().mockImplementation(async (_scope, data) => ({
    ...data,
    id: `id-${createIn.mock.calls.length}`,
  }));
});
afterEach(() => vi.useRealTimers());

describe("grok-cli expiry", () => {
  it("clamps an inflated expires_at to the access token's exp", async () => {
    await send(grokPost, {
      access_token: jwtExpiringIn(HOUR),
      expires_at: iso(365 * 24 * HOUR),
    });
    expect(createdWith().expiresAt).toBe(iso(HOUR));
  });

  it("clamps an inflated expires_in and derives the expiry from the token alone", async () => {
    await send(grokPost, [
      { accessToken: jwtExpiringIn(HOUR), expiresIn: 864000 },
      { accessToken: jwtExpiringIn(2 * HOUR) },
    ]);
    expect(createdWith(0).expiresAt).toBe(iso(HOUR));
    expect(createdWith(1).expiresAt).toBe(iso(2 * HOUR));
  });

  it("keeps an earlier caller expiry, and epoch seconds become ISO", async () => {
    await send(grokPost, [
      { access_token: jwtExpiringIn(5 * HOUR), expires_at: iso(HOUR) },
      { access_token: "opaque", expires_at: (NOW + HOUR) / 1000 },
    ]);
    expect(createdWith(0).expiresAt).toBe(iso(HOUR));
    expect(createdWith(1).expiresAt).toBe(iso(HOUR));
  });

  it("uses expires_in for an opaque token and null when nothing is known", async () => {
    await send(grokPost, [
      { access_token: "opaque", expires_in: 3600 },
      { access_token: "opaque" },
      { access_token: "opaque", expires_at: "not a date" },
    ]);
    expect(createdWith(0).expiresAt).toBe(iso(HOUR));
    expect(createdWith(1).expiresAt).toBeNull();
    expect(createdWith(2).expiresAt).toBeNull();
  });
});

describe("provider item mapping", () => {
  it("grok-cli stores only the fields it maps", async () => {
    await send(grokPost, {
      access_token: "opaque",
      refresh_token: "rt-fake",
      id_token: fakeJwt({ email: "id@example.com" }),
      name: "Work",
      id: "caller",
      provider: "openai",
      testStatus: "error",
    });
    expect(createdWith()).toEqual({
      provider: "grok-cli",
      authType: "oauth",
      accessToken: "opaque",
      refreshToken: "rt-fake",
      expiresAt: null,
      email: "id@example.com",
      displayName: "Work",
      providerSpecificData: {
        authMethod: "device_code",
        idToken: expect.any(String),
        email: "id@example.com",
      },
      testStatus: "active",
    });
  });

  it("codex strips server-controlled fields, backfills identity and keeps the rest", async () => {
    await send(codexPost, {
      accessToken: jwtExpiringIn(HOUR),
      idToken: fakeJwt({
        email: "codex@example.com",
        "https://api.openai.com/auth": { chatgpt_account_id: "acc", chatgpt_plan_type: "pro" },
      }),
      expiresAt: iso(100 * HOUR),
      id: "caller",
      provider: "openai",
      authType: "apikey",
      createdAt: "x",
      updatedAt: "x",
      priority: 3,
      isActive: false,
      testStatus: "unknown",
    });
    const data = createdWith();
    expect(data).toMatchObject({
      provider: "codex",
      authType: "oauth",
      email: "codex@example.com",
      expiresAt: iso(HOUR),
      lastRefreshAt: iso(0),
      priority: 3,
      isActive: false,
      testStatus: "unknown",
      providerSpecificData: { chatgptAccountId: "acc", chatgptPlanType: "pro" },
    });
    for (const key of ["id", "createdAt", "updatedAt"]) expect(data).not.toHaveProperty(key);
  });
});

describe.each([
  ["codex", codexPost],
  ["grok-cli", grokPost],
])("%s shared contract", (provider, post) => {
  it("reports each item in one response shape without echoing tokens", async () => {
    const res = await send(post, [
      { accessToken: "fake-secret-at", refreshToken: "fake-secret-rt", email: "a@example.com" },
      "nope",
      { email: "b@example.com" },
    ]);
    const text = await res.text();
    expect(text).not.toContain("fake-secret");
    expect(JSON.parse(text)).toEqual({
      total: 3,
      success: 1,
      failed: 2,
      results: [
        { index: 0, ok: true, id: "id-1", email: "a@example.com" },
        { index: 1, ok: false, error: "Item is not an object" },
        { index: 2, ok: false, error: expect.stringMatching(/^Missing access/) },
      ],
    });
    expect(createdWith()).toMatchObject({ provider, authType: "oauth", testStatus: "active" });
  });

  it("accepts an array, one object or { accounts }", async () => {
    const item = { accessToken: "opaque" };
    for (const body of [[item], item, { accounts: [item] }]) {
      expect(await (await send(post, body)).json()).toMatchObject({ total: 1, success: 1 });
    }
  });

  it("rejects invalid JSON and empty input", async () => {
    for (const body of ["{", "null", "[]", { accounts: [] }]) {
      expect((await send(post, body)).status).toBe(400);
    }
    expect(createIn).not.toHaveBeenCalled();
  });

  it("creates serially in the resolved scope", async () => {
    const scope = { ctx: {}, workspaceId: "w" };
    oauthScope.mockResolvedValue(scope);
    let running = 0;
    createIn.mockImplementation(async (_scope, data) => {
      expect(++running).toBe(1);
      await Promise.resolve();
      running--;
      return { ...data, id: "x" };
    });
    const res = await send(post, [{ accessToken: "a" }, { accessToken: "b" }]);
    expect(await res.json()).toMatchObject({ success: 2 });
    expect(createIn.mock.calls.every(([s]) => s === scope)).toBe(true);
  });

  it("returns a scope refusal before creating anything", async () => {
    oauthScope.mockResolvedValue(Response.json({ error: "Forbidden" }, { status: 403 }));
    expect((await send(post, { accessToken: "a" })).status).toBe(403);
    expect(createIn).not.toHaveBeenCalled();
  });
});

describe("parseAccountsInput", () => {
  const a = { accessToken: "a" };
  const b = { accessToken: "b" };
  it.each([
    ["empty", "  ", []],
    ["array", JSON.stringify([a, b]), [a, b]],
    ["single object", JSON.stringify(a), [a]],
    ["wrapped", JSON.stringify({ accounts: [a, b] }), [a, b]],
    ["concatenated", `${JSON.stringify(a)}\n${JSON.stringify(b)}`, [a, b]],
    ["comma-separated", `${JSON.stringify(a)}, ${JSON.stringify(b)},`, [a, b]],
  ])("parses %s input", (_name, text, expected) => {
    expect(parseAccountsInput(text)).toEqual(expected);
  });

  it("leaves brace sequences inside strings alone when splitting objects", () => {
    const tricky = { accessToken: "a", displayName: 'a}{b } , { \\"}{' };
    const text = `${JSON.stringify(tricky)}\n${JSON.stringify(b)}`;
    expect(parseAccountsInput(text)).toEqual([tricky, b]);
  });

  it("rejects malformed and non-object input", () => {
    expect(() => parseAccountsInput("{oops")).toThrow(SyntaxError);
    expect(() => parseAccountsInput("42")).toThrow("Input must be a JSON object");
  });
});
