// YAN-1231: remaining concurrent-login edge cases after YAN-739. xiaomi-mimo
// decrypt failures stay with their own session, stop-proxy clears a caller's own
// xiaomi-mimo flows and the owner's pre-flip unbound flows, a bound login that
// reuses a live listener renews its idle timeout, plus route-level gaps.
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/oauth/providers", () => ({
  exchangeTokens: vi.fn(async () => ({ accessToken: "at", email: "x@oauth.test" })),
}));
// decryptCallback succeeds only when the payload names this session's key.
vi.mock("@/lib/oauth/providers/xiaomi-mimo.js", () => ({
  decryptCallback: (key, u) => {
    const [k, sk] = u.split(":");
    if (k !== key.toString()) throw new Error("bad key");
    return { uid: `uid-${k}`, sk: sk || undefined };
  },
}));
const created = vi.hoisted(() => []);
vi.mock("@/lib/oauth/utils/server/shared.js", async (orig) => ({
  ...(await orig()),
  createSessionConnection: vi.fn(async (binding, data) => {
    const conn = { id: `c${created.length}`, provider: data.provider, binding };
    created.push(conn);
    return conn;
  }),
}));
const who = vi.hoisted(() => ({ ctx: { userId: "ua", instanceRole: "user" } }));
vi.mock("@/lib/oauth/scope", () => ({
  oauthScope: async () => ({ ctx: who.ctx, workspaceId: `w-${who.ctx.userId}` }),
  hostOnlyRefusal: async () => null,
  createIn: vi.fn(),
}));

const bind = (userId) => ({ userId, workspaceId: `w-${userId}`, ctx: { userId } });
const key = (k) => Buffer.from(k);
const req = (path) => new Request(`http://localhost${path}`);

let mimo;
let codex;
let xai;
let stopProxy;
let pendingBinding;
beforeEach(async () => {
  created.length = 0;
  who.ctx = { userId: "ua", instanceRole: "user" };
  mimo = await import("@/lib/oauth/utils/server/xiaomi-mimo.js");
  codex = await import("@/lib/oauth/utils/server/codex.js");
  xai = await import("@/lib/oauth/utils/server/xai.js");
  stopProxy = (await import("@/lib/oauth/routes/stopProxy.js")).default;
  pendingBinding = await import("@/lib/oauth/pendingBinding");
  mimo.stopXiaomiMimoProxy();
  for (const s of codex.codexLiveSessions()) codex.clearCodexSession(s.state);
  for (const s of xai.xaiLiveSessions()) xai.clearXaiSession(s.state);
});
afterEach(() => {
  vi.useRealTimers();
  codex.stopCodexProxy();
  xai.stopXaiProxy();
  mimo.stopXiaomiMimoProxy();
});

describe("xiaomi-mimo per-user sessions", () => {
  const status = (s) => mimo.getXiaomiMimoSessionStatus(s)?.status;

  it("a payload no key decrypts leaves other users' bound logins pending", async () => {
    mimo.registerXiaomiMimoSession({ state: "a", privateKeyDer: key("ka"), binding: bind("ua") });
    mimo.registerXiaomiMimoSession({ state: "b", privateKeyDer: key("kb"), binding: bind("ub") });
    const out = await mimo.handleXiaomiMimoCallback("stranger:sk");
    expect(out.status).toBe(400);
    expect(status("a")).toBe("pending");
    expect(status("b")).toBe("pending");
  });

  it("a decrypted payload without sk fails only its own session", async () => {
    mimo.registerXiaomiMimoSession({ state: "a", privateKeyDer: key("ka"), binding: bind("ua") });
    mimo.registerXiaomiMimoSession({ state: "b", privateKeyDer: key("kb"), binding: bind("ub") });
    const out = await mimo.handleXiaomiMimoCallback("kb");
    expect(out.status).toBe(400);
    expect(status("a")).toBe("pending");
    expect(status("b")).toBe("error");
  });

  it("a good payload completes only the matching session", async () => {
    mimo.registerXiaomiMimoSession({ state: "a", privateKeyDer: key("ka"), binding: bind("ua") });
    mimo.registerXiaomiMimoSession({ state: "b", privateKeyDer: key("kb"), binding: bind("ub") });
    const out = await mimo.handleXiaomiMimoCallback("kb:secret");
    expect(out.status).toBe(200);
    expect(status("a")).toBe("pending");
    expect(mimo.getXiaomiMimoSessionStatus("b").result.accessToken).toBe("secret");
  });

  it("a callback whose session was cancelled mid-flight does not report success", async () => {
    mimo.registerXiaomiMimoSession({ state: "a", privateKeyDer: key("ka"), binding: bind("ua") });
    mimo.registerXiaomiMimoSession({ state: "b", privateKeyDer: key("kb"), binding: bind("ub") });
    const pending = mimo.handleXiaomiMimoCallback("ka:secret");
    mimo.clearXiaomiMimoSessionsFor("ua"); // stop-proxy lands while the provider module loads
    const out = await pending;
    expect(out.status).toBe(400);
    expect(mimo.getXiaomiMimoSessionStatus("a")).toBeNull();
    expect(status("b")).toBe("pending");
  });

  it("switch off (nothing bound): an undecryptable payload fails every pending login, as before", async () => {
    mimo.registerXiaomiMimoSession({ state: "a", privateKeyDer: key("ka") });
    mimo.registerXiaomiMimoSession({ state: "b", privateKeyDer: key("kb") });
    await mimo.handleXiaomiMimoCallback("stranger:sk");
    expect(status("a")).toBe("error");
    expect(status("b")).toBe("error");
  });

  it("stop-proxy clears the caller's own pending logins and forgets their bindings", async () => {
    mimo.registerXiaomiMimoSession({ state: "a", privateKeyDer: key("ka"), binding: bind("ua") });
    mimo.registerXiaomiMimoSession({ state: "b", privateKeyDer: key("kb"), binding: bind("ub") });
    pendingBinding.rememberBinding("a", { provider: "xiaomi-mimo", ...bind("ua") });
    const res = await stopProxy("xiaomi-mimo", req("/api/oauth/xiaomi-mimo/stop-proxy"));
    expect(await res.json()).toEqual({ success: true, listenerKept: true });
    expect(mimo.getXiaomiMimoSessionStatus("a")).toBeNull();
    expect(pendingBinding.bindingFor("a")).toBeNull();
    expect(status("b")).toBe("pending");
  });
});

describe("pre-flip unbound login", () => {
  const unbound = (state) =>
    codex.registerCodexSession({
      state,
      codeVerifier: "cv",
      redirectUri: "http://localhost:1455/auth/callback",
    });

  it("the instance owner clears it with their own stop-proxy", async () => {
    who.ctx = { userId: "owner", instanceRole: "owner" };
    unbound("legacy");
    const res = await stopProxy("codex", req("/api/oauth/codex/stop-proxy"));
    expect(await res.json()).toEqual({ success: true });
    expect(codex.getCodexSessionStatus("legacy")).toBeNull();
  });

  it("any other user leaves it alone and the listener is kept", async () => {
    unbound("legacy");
    const res = await stopProxy("codex", req("/api/oauth/codex/stop-proxy"));
    expect(await res.json()).toEqual({ success: true, listenerKept: true });
    expect(codex.getCodexSessionStatus("legacy").status).toBe("pending");
  });
});

const listening = (port) =>
  new Promise((resolve) => {
    const sock = net.createConnection({ port, host: "127.0.0.1" });
    sock.once("connect", () => {
      sock.destroy();
      resolve(true);
    });
    sock.once("error", () => resolve(false));
  });

describe("idle timer re-arm", () => {
  it("a bound login registered on a reused listener gets a full timeout window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // An unbound pre-flip flow opened the listener; nothing bound is live yet.
    expect((await xai.startXaiProxy(1)).success).toBe(true);
    xai.registerXaiSession({ state: "legacy", codeVerifier: "cv", redirectUri: "r" });

    vi.advanceTimersByTime(4 * 60_000 + 50_000);
    expect((await xai.startXaiProxy(1)).success).toBe(true);
    xai.registerXaiSession({
      state: "new",
      codeVerifier: "cv",
      redirectUri: "r",
      binding: bind("ua"),
    });

    vi.advanceTimersByTime(60_000); // past the first flow's deadline
    expect(await listening(56121)).toBe(true);

    vi.advanceTimersByTime(4 * 60_000);
    expect(await listening(56121)).toBe(false);
  });
});

describe("routes", () => {
  it("start-proxy refuses a state another user holds with 409, before starting anything", async () => {
    const startProxy = (await import("@/lib/oauth/routes/startProxy.js")).default;
    codex.registerCodexSession({
      state: "held",
      codeVerifier: "cv",
      redirectUri: "r",
      binding: bind("ub"),
    });
    const url = "/api/oauth/codex/start-proxy?app_port=1&state=held";
    const res = await startProxy("codex", req(url), {
      searchParams: new URL(`http://x${url}`).searchParams,
    });
    expect(res.status).toBe(409);
    expect(codex.getCodexSessionStatus("held").binding.userId).toBe("ub");
    expect(await listening(1455)).toBe(false);
  });

  it("manual-code releases the xAI listener once the last bound login completes", async () => {
    const manualCode = (await import("@/lib/oauth/routes/manualCode.js")).default;
    expect((await xai.startXaiProxy(1)).success).toBe(true);
    xai.registerXaiSession({
      state: "mine",
      codeVerifier: "cv",
      redirectUri: "r",
      binding: bind("ua"),
    });
    xai.registerXaiSession({
      state: "theirs",
      codeVerifier: "cv",
      redirectUri: "r",
      binding: bind("ub"),
    });

    let res = await manualCode("xai", req("/api/oauth/xai/manual-code"), {
      body: { code: "c", state: "mine" },
    });
    expect(res.status).toBe(200);
    expect(xai.getXaiSessionStatus("mine")).toBeNull();
    expect(await listening(56121)).toBe(true); // another user still waits

    who.ctx = { userId: "ub", instanceRole: "user" };
    res = await manualCode("xai", req("/api/oauth/xai/manual-code"), {
      body: { code: "c", state: "theirs" },
    });
    expect(res.status).toBe(200);
    expect(await listening(56121)).toBe(false);
  });
});
