// YAN-1247: src/proxy.js skips /api/settings/database so Next never buffers a
// streamed restore. The route runs the routePolicy edge check itself
// (alwaysProtected, instance.hostOps) before it reads any body byte.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hasValidSession: vi.fn(),
  cliTokenAccepted: vi.fn(),
  principalCan: vi.fn(),
  singleUserMode: vi.fn(),
}));

vi.mock("@/lib/users/session", () => ({
  getPrincipal: vi.fn(async () => null),
  hasValidSession: mocks.hasValidSession,
  cliTokenAccepted: mocks.cliTokenAccepted,
  principalCan: mocks.principalCan,
  resolvePrincipal: vi.fn(async () => null),
  singleUserMode: mocks.singleUserMode,
}));
vi.mock("@/lib/db/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getSettings: vi.fn(async () => ({ requireLogin: false })),
  importDb: vi.fn(),
  exportDbToFile: vi.fn(),
  importDbStream: vi.fn(),
}));
// The handler's own re-auth would admit every request below: only the edge
// check (session or CLI token, then instance.hostOps) can deny them.
vi.mock("@/lib/auth/cliToken", () => ({ hasValidCliToken: vi.fn(async () => true) }));
vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardPassword: vi.fn(async () => true),
  verifyDashboardAuthToken: vi.fn(async () => false),
  getDashboardAuthSession: vi.fn(async () => null),
}));
vi.mock("@/lib/network/outboundProxy", () => ({ applyOutboundProxyEnv: vi.fn() }));
vi.mock("@/lib/users/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/users/audit.js", () => ({ audit: vi.fn() }));
vi.mock("@/lib/users/featureSwitch", () => ({
  requireMultiUser: vi.fn(),
  isMultiUserEnabled: vi.fn(async () => false),
}));
vi.mock("@/lib/users/featureSwitch.js", () => ({
  requireMultiUser: vi.fn(),
  isMultiUserEnabled: vi.fn(async () => false),
}));

const db = await import("@/lib/db/index.js");
const { enforceRoutePolicy } = await import("@/dashboardGuard");
const route = await import("@/app/api/settings/database/route.js");

const URL_ = "http://localhost/api/settings/database";
const MIB = 1024 ** 2;

/** A raw upload whose body stream records whether anything pulled from it. */
function rawRequest(headers = {}) {
  const state = { pulled: false };
  const body = new ReadableStream(
    {
      pull(controller) {
        state.pulled = true;
        controller.enqueue(new TextEncoder().encode('{"settings":{}}'));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const request = new Request(URL_, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-tokenhop-snapshot-upload": "raw",
      ...headers,
    },
    body,
    duplex: "half",
  });
  return { request: Object.assign(request, { cookies: { get: () => undefined } }), state };
}

const getRequest = () => Object.assign(new Request(URL_), { cookies: { get: () => undefined } });

const savedCap = process.env.TOKENHOP_INSTANCE_IMPORT_MAX_BODY_SIZE;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hasValidSession.mockResolvedValue(false);
  mocks.cliTokenAccepted.mockResolvedValue(false);
  mocks.principalCan.mockResolvedValue(true);
  mocks.singleUserMode.mockResolvedValue(true);
  db.importDbStream.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  if (savedCap === undefined) delete process.env.TOKENHOP_INSTANCE_IMPORT_MAX_BODY_SIZE;
  else process.env.TOKENHOP_INSTANCE_IMPORT_MAX_BODY_SIZE = savedCap;
});

describe("proxy matcher (YAN-1247)", () => {
  it("skips exactly /api/settings/database and still matches everything else", async () => {
    vi.doMock("../../src/dashboardGuard.js", () => ({ proxy: vi.fn() }));
    const { config } = await import("../../src/proxy.js");
    // Next compiles matcher sources with this parser. (The full
    // getMiddlewareMatchers loads app-render AsyncLocalStorage, which throws
    // under vitest.)
    const { tryToParsePath } = await import("next/dist/lib/try-to-parse-path.js");
    const regexps = config.matcher.map((source) => new RegExp(tryToParsePath(source).regexStr));
    const proxied = (p) => regexps.some((re) => re.test(p));
    expect(proxied("/api/settings/database")).toBe(false);
    expect(proxied("/api/settings/database/")).toBe(false);
    for (const p of [
      "/",
      "/dashboard",
      "/api/settings",
      "/api/settings/databases",
      "/api/settings/database/x",
      "/api/settings/config/import",
      "/api/v1/chat/completions",
    ]) {
      expect(proxied(p), p).toBe(true);
    }
  });
});

describe("enforceRoutePolicy", () => {
  it("fails closed for a key without its own row", async () => {
    const res = await enforceRoutePolicy(getRequest(), "/api/settings/nope");
    expect(res.status).toBe(403);
  });
});

describe("/api/settings/database edge check in the route (YAN-1247)", () => {
  it("denies an unauthenticated raw restore before reading the body", async () => {
    const { request, state } = rawRequest({ "x-9r-password": "pw" });
    const res = await route.POST(request);
    expect(res.status).toBe(401);
    expect(state.pulled).toBe(false);
    expect(db.importDbStream).not.toHaveBeenCalled();
  });

  it("is alwaysProtected: single-user mode (login off) does not open it", async () => {
    mocks.singleUserMode.mockResolvedValue(true);
    const { request, state } = rawRequest();
    expect((await route.POST(request)).status).toBe(401);
    expect(state.pulled).toBe(false);
  });

  it("denies a session without instance.hostOps before reading the body", async () => {
    mocks.hasValidSession.mockResolvedValue(true);
    mocks.principalCan.mockResolvedValue(false);
    const { request, state } = rawRequest();
    const res = await route.POST(request);
    expect(res.status).toBe(403);
    expect(mocks.principalCan).toHaveBeenCalledWith(request, "instance.hostOps", {
      anyWorkspace: false,
    });
    expect(state.pulled).toBe(false);
    expect(db.importDbStream).not.toHaveBeenCalled();
  });

  it("guards the export too", async () => {
    expect((await route.GET(getRequest())).status).toBe(401);
    expect(db.exportDbToFile).not.toHaveBeenCalled();
    mocks.hasValidSession.mockResolvedValue(true);
    mocks.principalCan.mockResolvedValue(false);
    expect((await route.GET(getRequest())).status).toBe(403);
    expect(db.exportDbToFile).not.toHaveBeenCalled();
  });

  it("admits the CLI token and streams with a cap above the proxy limit", async () => {
    process.env.TOKENHOP_INSTANCE_IMPORT_MAX_BODY_SIZE = "1gb";
    mocks.cliTokenAccepted.mockResolvedValue(true);
    const { request } = rawRequest({ "content-length": String(200 * MIB) });
    const res = await route.POST(request);
    expect(res.status).toBe(200);
    expect(db.importDbStream).toHaveBeenCalledTimes(1);
    expect(db.importDbStream.mock.calls[0][1]).toMatchObject({
      maxBytes: 1024 * MIB,
      declaredBytes: 200 * MIB,
    });
  });
});
