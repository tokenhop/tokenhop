// YAN-3730: the grok-cli bulk-import route must not trust a caller-supplied expiry
// beyond the access token's own JWT `exp`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const NOW = Date.parse("2026-08-01T12:00:00.000Z");
const HOUR = 3600 * 1000;
const iso = (ms) => new Date(NOW + ms).toISOString();
const fakeJwt = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
const jwtExpiringIn = (ms, extra = {}) =>
  fakeJwt({ exp: Math.floor((NOW + ms) / 1000), iat: Math.floor(NOW / 1000), ...extra });

const { createIn, oauthScope } = vi.hoisted(() => ({ createIn: vi.fn(), oauthScope: vi.fn() }));
vi.mock("@/lib/oauth/scope", () => ({ createIn, oauthScope }));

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

describe("grok-cli item mapping", () => {
  it("stores only the fields it maps", async () => {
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
});
