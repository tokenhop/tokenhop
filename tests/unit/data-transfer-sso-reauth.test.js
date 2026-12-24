// YAN-1012: fresh SSO re-auth for instance/workspace export/import. Real slots,
// sealing, DB, routes and databaseTransfer; only protocol I/O and the core
// snapshot layer are mocked.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { seedTenancy } from "../setup/tenancyHarness.js";

const m = vi.hoisted(() => ({
  jar: new Map(),
  multi: true,
  verify: vi.fn(),
  exportWorkspace: vi.fn(),
  importWorkspace: vi.fn(),
  exportDb: vi.fn(),
  importDb: vi.fn(),
  importDbStream: vi.fn(),
  onListWorkspaces: null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n) => (m.jar.has(n) ? { value: m.jar.get(n) } : undefined),
    set: (n, v) => m.jar.set(n, v),
    delete: (n) => m.jar.delete(n),
  }),
  headers: async () => new Headers({ cookie: `auth_token=${m.jar.get("auth_token") || ""}` }),
}));
vi.mock("@/lib/auth/dashboardSession.js", async (original) => ({
  ...(await original()),
  shouldUseSecureCookie: () => true,
}));
vi.mock("@/lib/auth/oidc.js", async (original) => ({
  ...(await original()),
  getPublicOrigin: () => "https://hop.test",
  getOidcRuntimeConfig: async () => ({
    issuerUrl: "https://idp.test",
    clientId: "client",
    scopes: "openid",
  }),
  fetchOidcDiscovery: async () => ({
    issuer: "https://idp.test",
    authorization_endpoint: "https://idp.test/auth",
  }),
  exchangeOidcCode: async () => ({ id_token: "t", access_token: "a" }),
  verifyOidcIdToken: m.verify,
}));
vi.mock("@/lib/users/featureSwitch.js", () => ({
  isMultiUserEnabled: async () => m.multi,
  requireMultiUser: async () =>
    m.multi ? null : NextResponse.json({ error: "Not found" }, { status: 404 }),
}));
vi.mock("@/lib/db/workspaceTransfer.js", () => ({
  exportWorkspace: m.exportWorkspace,
  importWorkspace: m.importWorkspace,
}));
vi.mock("@/lib/db/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  listWorkspaces: async (...args) => {
    m.onListWorkspaces?.();
    return (await importOriginal()).listWorkspaces(...args);
  },
  importDb: m.importDb,
  getSettings: vi.fn(async () => ({})),
  exportDbToFile: m.exportDb,
  importDbStream: m.importDbStream,
}));
vi.mock("@/lib/network/outboundProxy", () => ({ applyOutboundProxyEnv: vi.fn() }));
vi.mock("@/lib/auth/cliToken", () => ({ hasValidCliToken: async () => false }));

const savedEnv = process.env.TOKENHOP_MULTI_USER;
const WS_PASSPHRASE = "pass-phrase";
let t, db, proof, slots, cookieStore, transfer, ssoData;

const req = (path, body, method = "POST", headers = {}) =>
  new NextRequest(`https://hop.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      cookie: `auth_token=${m.jar.get("auth_token") || ""}`,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
async function auth(seed = t.a) {
  const { createDashboardAuthToken } = await import("@/lib/auth/dashboardSession.js");
  m.jar.set(
    "auth_token",
    await createDashboardAuthToken({
      sub: seed.user.id,
      sv: seed.user.sessionVersion,
      wid: seed.personal,
    }),
  );
}
const purposeOf = (action) => slots.DATA_TRANSFER_PURPOSES[action];
async function complete() {
  const state = await slots.openSsoProofState(m.jar.get(slots.SSO_PROOF_COOKIE));
  return proof.handleSsoProofCallback(
    new NextRequest(
      `https://hop.test/api/auth/oidc/callback?state=${encodeURIComponent(state.flow)}&code=code`,
    ),
    "oidc",
    cookieStore,
  );
}
/** Full begin -> callback -> consume; returns the one-time ssoProof. */
async function mint(action, workspaceId = null) {
  await proof.beginSsoProof(req("/api/me/reauth", {}), t.a.ctx, {
    provider: "oidc",
    purpose: purposeOf(action),
    workspaceId,
  });
  await complete();
  return (await proof.consumeSsoResult(t.a.ctx, purposeOf(action), workspaceId)).ssoProof;
}
const wsCtx = (id) => ({ params: Promise.resolve({ id }) });
const wsExport = async (ssoProof, id = t.shared.id, extra = {}) =>
  (await import("@/app/api/workspaces/[id]/export/route.js")).POST(
    req(`/api/workspaces/${id}/export`, { passphrase: WS_PASSPHRASE, ssoProof, ...extra }),
    wsCtx(id),
  );
const wsImport = async (ssoProof, id = t.shared.id) =>
  (await import("@/app/api/workspaces/[id]/import/route.js")).POST(
    req(`/api/workspaces/${id}/import`, { passphrase: WS_PASSPHRASE, ssoProof, data: { v: 1 } }),
    wsCtx(id),
  );
const instExport = async (ssoProof) =>
  (await import("@/app/api/settings/database/route.js")).GET(
    req("/api/settings/database", undefined, "GET", { "x-tokenhop-sso-proof": ssoProof }),
  );
const instImport = async (body) =>
  (await import("@/app/api/settings/database/route.js")).POST(req("/api/settings/database", body));

beforeEach(async () => {
  process.env.TOKENHOP_MULTI_USER = "on";
  m.multi = true;
  db = await (await import("@/lib/db/driver.js")).getAdapter();
  db.run("DELETE FROM _meta WHERE key = 'defaultWorkspaceId'");
  t = await seedTenancy();
  db.run(
    "INSERT INTO settings(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
    [JSON.stringify({ requireLogin: true, authMode: "saml" })],
  );
  await (await import("@/lib/db/repos/identitiesRepo.js")).linkIdentityUnscoped(t.a.user.id, {
    provider: "oidc",
    issuer: "https://idp.test",
    subject: "actor-sub",
  });
  t.a.user = await (await import("@/lib/db/repos/usersRepo.js")).getUserUnscoped(t.a.user.id);
  m.jar.clear();
  vi.clearAllMocks();
  await auth();
  proof = await import("@/lib/users/ssoPreview.js");
  slots = await import("@/lib/users/ssoProofState.js");
  ssoData = await import("@/lib/users/ssoDataProof.js");
  transfer = await import("@/lib/users/databaseTransfer.js");
  slots.resetProofSlots();
  const limiter = await import("@/lib/auth/loginLimiter.js");
  limiter.resetLoginLimiter();
  cookieStore = await (await import("next/headers")).cookies();
  m.verify.mockResolvedValue({
    iss: "https://idp.test",
    sub: "actor-sub",
    auth_time: Math.floor(Date.now() / 1000),
  });
  m.exportWorkspace.mockResolvedValue({ snapshot: true });
  m.importWorkspace.mockResolvedValue(undefined);
  m.exportDb.mockImplementation(async () => ({
    size: 11,
    openStream: () => Readable.from([Buffer.from('{"db":true}')]),
    cleanup: vi.fn(),
  }));
  m.importDbStream.mockResolvedValue(undefined);
  m.importDb.mockResolvedValue(undefined);
});
afterAll(() => {
  if (savedEnv === undefined) delete process.env.TOKENHOP_MULTI_USER;
  else process.env.TOKENHOP_MULTI_USER = savedEnv;
});

describe("data-transfer proof lifecycle", () => {
  it("maps every action to its own purpose with action-specific redirects", async () => {
    expect(new Set(Object.values(slots.DATA_TRANSFER_PURPOSES)).size).toBe(4);
    await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
      provider: "oidc",
      purpose: purposeOf("workspace.import"),
      workspaceId: t.shared.id,
    });
    expect((await complete()).headers.get("location")).toBe(
      `https://hop.test/dashboard/settings?ssoReauth=workspace.import&workspace=${t.shared.id}#data`,
    );
    await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
      provider: "oidc",
      purpose: purposeOf("instance.export"),
    });
    expect((await complete()).headers.get("location")).toBe(
      "https://hop.test/dashboard/settings?ssoReauth=instance.export#data",
    );
  });

  it("failure redirects to the fixed settings failure path", async () => {
    await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
      provider: "oidc",
      purpose: purposeOf("instance.import"),
    });
    m.verify.mockResolvedValue({ iss: "https://idp.test", sub: "other", auth_time: 1e9 });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await complete()).headers.get("location")).toBe(
      "https://hop.test/dashboard/settings?ssoReauth=failed#data",
    );
  });

  it("is bound to the exact action: a different purpose cannot consume it", async () => {
    await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
      provider: "oidc",
      purpose: purposeOf("instance.export"),
    });
    await complete();
    expect(await proof.consumeSsoResult(t.a.ctx, purposeOf("instance.import"))).toBeNull();
    const { ssoProof } = await proof.consumeSsoResult(t.a.ctx, purposeOf("instance.export"));
    const base = { actorId: t.a.user.id, sv: t.a.user.sessionVersion, workspaceId: null };
    expect(() =>
      ssoData.consumeDataTransferProof(ssoProof, {
        ...base,
        purpose: purposeOf("instance.import"),
      }),
    ).toThrow(); // cross-action; consuming burned it
    expect(() =>
      ssoData.consumeDataTransferProof(ssoProof, {
        ...base,
        purpose: purposeOf("instance.export"),
      }),
    ).toThrow(); // one-time
  });

  it("binds the workspace, actor and sv; one-time", async () => {
    const mk = () => mint("workspace.export", t.shared.id);
    const base = { purpose: purposeOf("workspace.export"), sv: t.a.user.sessionVersion };
    const good = { ...base, actorId: t.a.user.id, workspaceId: t.shared.id };
    for (const bad of [
      { workspaceId: t.a.personal },
      { workspaceId: null },
      { actorId: t.b.user.id },
      { sv: base.sv + 1 },
    ]) {
      const p = await mk();
      expect(() => ssoData.consumeDataTransferProof(p, { ...good, ...bad })).toThrow();
    }
    const p = await mk();
    expect(ssoData.consumeDataTransferProof(p, good)).toMatchObject({ stage: "action_proof" });
    expect(() => ssoData.consumeDataTransferProof(p, good)).toThrow();
  });

  it("expires after the inherited 5 minute TTL", async () => {
    const p = await mint("instance.export");
    const slot = slots.peekProofSlot(p);
    expect(slot.expiresAt).toBeLessThanOrEqual(Date.now() + 300_000);
    expect(slots.peekProofSlot(p, slot.expiresAt)).toBeNull();
    expect(() =>
      ssoData.consumeDataTransferProof("expired-ref", {
        purpose: purposeOf("instance.export"),
        actorId: t.a.user.id,
        sv: t.a.user.sessionVersion,
      }),
    ).toThrow();
  });

  it("workspace owner demotion between begin and consume fails closed", async () => {
    await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
      provider: "oidc",
      purpose: purposeOf("workspace.export"),
      workspaceId: t.shared.id,
    });
    await complete();
    db.run("UPDATE memberships SET role = 'manager' WHERE workspaceId = ? AND userId = ?", [
      t.shared.id,
      t.a.user.id,
    ]);
    await expect(
      proof.consumeSsoResult(t.a.ctx, purposeOf("workspace.export"), t.shared.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Begin is refused for a non-owner as well.
    await expect(
      proof.beginSsoProof(req("/x", {}), t.a.ctx, {
        provider: "oidc",
        purpose: purposeOf("workspace.export"),
        workspaceId: t.shared.id,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("/api/me/reauth", () => {
  it("is hidden while the switch is off and refuses malformed or unauthorized actions", async () => {
    const { POST, GET } = await import("@/app/api/me/reauth/route.js");
    const post = (b) => POST(req("/api/me/reauth", b));
    m.multi = false;
    expect((await post({ provider: "oidc", action: "instance.export" })).status).toBe(404);
    m.multi = true;
    expect((await post({ provider: "oidc", action: "nope" })).status).toBe(400);
    expect((await post({ provider: "oidc", action: "instance.export", extra: 1 })).status).toBe(
      400,
    );
    expect(
      (await post({ provider: "oidc", action: "instance.export", workspaceId: t.shared.id }))
        .status,
    ).toBe(400);
    expect((await post({ provider: "oidc", action: "workspace.export" })).status).toBe(400);
    // Non-member of the workspace: 404, no existence leak.
    expect(
      (await post({ provider: "oidc", action: "workspace.export", workspaceId: t.b.personal }))
        .status,
    ).toBe(404);
    // Member but not owner: 403.
    await auth(t.b);
    const denied = await post({
      provider: "oidc",
      action: "workspace.import",
      workspaceId: t.shared.id,
    });
    expect(denied.status).toBe(403);
    expect((await GET(req("/api/me/reauth?action=instance.export", undefined, "GET"))).status).toBe(
      403,
    );
  });

  it("begins and returns a proof once via GET", async () => {
    const { POST, GET } = await import("@/app/api/me/reauth/route.js");
    const res = await POST(
      req("/api/me/reauth", {
        provider: "oidc",
        action: "workspace.export",
        workspaceId: t.shared.id,
      }),
    );
    expect(res.status).toBe(200);
    expect(new URL((await res.json()).authorizeUrl).searchParams.get("prompt")).toBe("login");
    await complete();
    const url = `/api/me/reauth?action=workspace.export&workspaceId=${t.shared.id}`;
    const ok = await GET(req(url, undefined, "GET"));
    expect(ok.status).toBe(200);
    expect(typeof (await ok.json()).ssoProof).toBe("string");
    expect((await GET(req(url, undefined, "GET"))).status).toBe(404);
  });
});

describe("export/import with an SSO proof", () => {
  it("SSO-only owner can export the instance and import a workspace; replay fails", async () => {
    const p = await mint("instance.export");
    const ok = await instExport(p);
    expect(ok.status).toBe(200);
    expect(m.exportDb).toHaveBeenCalledTimes(1);
    expect((await instExport(p)).status).toBe(401); // replay
    expect(m.exportDb).toHaveBeenCalledTimes(1);

    const w = await mint("workspace.import", t.shared.id);
    expect((await wsImport(w)).status).toBe(200);
    expect(m.importWorkspace).toHaveBeenCalledTimes(1);
    expect((await wsImport(w)).status).toBe(401);
    expect(m.importWorkspace).toHaveBeenCalledTimes(1);

    // Audit records the re-auth method, never the proof value.
    const rows = db.all(
      "SELECT action, after FROM auditEvents WHERE action IN ('db.export','workspace.import') AND result IS NOT 'failure'",
    );
    for (const action of ["db.export", "workspace.import"]) {
      const row = rows.find((r) => r.action === action);
      expect(JSON.parse(row.after)).toMatchObject({ reauth: "sso" });
    }
    expect(JSON.stringify(rows)).not.toContain(p);
    expect(JSON.stringify(rows)).not.toContain(w);
  });

  it("instance import accepts a proof and never forwards it to importDb", async () => {
    const p = await mint("instance.import");
    const res = await instImport({
      ssoProof: p,
      passphrase: WS_PASSPHRASE,
      settings: {},
      marker: 1,
    });
    expect(res.status).toBe(200);
    expect(JSON.stringify(m.importDb.mock.calls[0][0])).not.toContain(p);
    expect(m.importDb.mock.calls[0][0]).toMatchObject({ marker: 1 });
    expect(m.importDb.mock.calls[0][0]).not.toHaveProperty("ssoProof");
  });

  it("rejects a proof for the wrong action or workspace", async () => {
    expect((await instExport(await mint("instance.import"))).status).toBe(401);
    expect((await wsImport(await mint("workspace.export", t.shared.id))).status).toBe(401);
    expect((await wsExport(await mint("workspace.export", t.a.personal))).status).toBe(401);
    expect(m.exportDb).not.toHaveBeenCalled();
    expect(m.exportWorkspace).not.toHaveBeenCalled();
    expect(m.importWorkspace).not.toHaveBeenCalled();
  });

  it("stale sv, demoted admin, owner demotion and deactivation fail closed", async () => {
    let p = await mint("instance.export");
    db.run("UPDATE users SET sessionVersion = sessionVersion + 1 WHERE id = ?", [t.a.user.id]);
    expect((await instExport(p)).status).toBeGreaterThanOrEqual(401);
    expect(m.exportDb).not.toHaveBeenCalled();
    db.run("UPDATE users SET sessionVersion = sessionVersion - 1 WHERE id = ?", [t.a.user.id]);

    p = await mint("instance.export");
    db.run("UPDATE users SET instanceRole = 'user' WHERE id = ?", [t.a.user.id]);
    // Route principal is resolved from the live row (401/403); the helper's own
    // live re-read after consumption must also refuse (403).
    expect((await instExport(p)).status).toBeGreaterThanOrEqual(401);
    db.run("UPDATE users SET instanceRole = 'owner' WHERE id = ?", [t.a.user.id]);

    p = await mint("workspace.export", t.shared.id);
    db.run("UPDATE memberships SET role = 'manager' WHERE workspaceId = ? AND userId = ?", [
      t.shared.id,
      t.a.user.id,
    ]);
    expect((await wsExport(p)).status).toBeGreaterThanOrEqual(401);
    expect(m.exportWorkspace).not.toHaveBeenCalled();
    db.run("UPDATE memberships SET role = 'owner' WHERE workspaceId = ? AND userId = ?", [
      t.shared.id,
      t.a.user.id,
    ]);

    p = await mint("instance.export");
    db.run("UPDATE users SET status = 'disabled' WHERE id = ?", [t.a.user.id]);
    expect((await instExport(p)).status).toBeGreaterThanOrEqual(401);
    expect(m.exportDb).not.toHaveBeenCalled();
  });

  it("helper re-reads the live row after consuming the proof (demoted admin -> 403)", async () => {
    const p = await mint("instance.export");
    db.run("UPDATE users SET instanceRole = 'user' WHERE id = ?", [t.a.user.id]);
    const res = await transfer.reauthActor(
      req("/x", {}),
      { ...t.a.ctx, instanceRole: "owner", via: "session" },
      { ssoProof: p },
      { purpose: purposeOf("instance.export"), instanceAdmin: true },
    );
    expect(res.status).toBe(403);
    expect(slots.peekProofSlot(p)).toBeNull(); // consumed even though refused
  });

  it("requires exactly one of password / ssoProof (400)", async () => {
    const p = await mint("workspace.export", t.shared.id);
    const both = await wsExport(p, t.shared.id, { password: "pw" });
    expect(both.status).toBe(400);
    expect(slots.peekProofSlot(p)).not.toBeNull(); // rejected before any consumption
    const none = await wsExport(undefined);
    expect(none.status).toBe(400);
    expect((await wsExport("x".repeat(129))).status).toBe(400);
    expect((await instImport({ password: "pw", ssoProof: p, passphrase: "p" })).status).toBe(400);
  });

  it("CLI / non-session principals can never use an SSO proof", async () => {
    const p = await mint("instance.export");
    const principal = { userId: t.a.user.id, instanceRole: "owner", via: "cli" };
    const res = await transfer.reauthActor(
      req("/x", {}),
      principal,
      { ssoProof: p },
      { purpose: purposeOf("instance.export"), instanceAdmin: true },
    );
    expect(res.status).toBe(403);
    // A session principal without a verified sv claim is also refused.
    const noClaims = await transfer.reauthActor(
      new Request("https://hop.test/x"),
      { ...principal, via: "session" },
      { ssoProof: p },
      { purpose: purposeOf("instance.export"), instanceAdmin: true },
    );
    expect(noClaims.status).toBe(409);
  });

  it("switch-off legacy path ignores an ssoProof and grants nothing", async () => {
    const p = await mint("instance.export");
    m.multi = false;
    m.jar.delete("auth_token");
    const res = await instExport(p);
    expect(res.status).toBe(401);
    expect(m.exportDb).not.toHaveBeenCalled();
    expect(slots.peekProofSlot(p)).not.toBeNull(); // never consumed
  });
});

describe("YAN-1238 proof retry after a recoverable import failure", () => {
  const RETAINED = "x-tokenhop-sso-proof-retained";
  const coded = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });
  const retained = (res) => res.headers.get(RETAINED);
  const wsImportData = async (ssoProof, data, id = t.shared.id) =>
    (await import("@/app/api/workspaces/[id]/import/route.js")).POST(
      req(`/api/workspaces/${id}/import`, { passphrase: WS_PASSPHRASE, ssoProof, data }),
      wsCtx(id),
    );
  const rawImport = async (ssoProof, text, headers = {}) =>
    (await import("@/app/api/settings/database/route.js")).POST(
      new NextRequest("https://hop.test/api/settings/database", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `auth_token=${m.jar.get("auth_token") || ""}`,
          "x-tokenhop-snapshot-upload": "raw",
          "x-tokenhop-sso-proof": ssoProof,
          "x-tokenhop-backup-passphrase": WS_PASSPHRASE,
          ...headers,
        },
        body: text,
      }),
    );
  /** The core reads the whole upload before it can fail on the passphrase or users. */
  const drainThen = (err) => async (body) => {
    const it = body[Symbol.asyncIterator]();
    while (!(await it.next()).done);
    if (err) throw err;
  };

  it("workspace: a wrong passphrase keeps the proof; success then spends it", async () => {
    const p = await mint("workspace.import", t.shared.id);
    const { expiresAt } = slots.peekProofSlot(p);
    m.importWorkspace.mockRejectedValueOnce(coded("PASSPHRASE_INVALID"));
    const wrong = await wsImport(p);
    expect(wrong.status).toBe(400);
    expect(retained(wrong)).toBe("true");
    expect(slots.peekProofSlot(p).expiresAt).toBe(expiresAt); // never extended

    const ok = await wsImport(p);
    expect(ok.status).toBe(200);
    expect(retained(ok)).toBeNull();
    expect((await wsImport(p)).status).toBe(401); // replay after success
    expect(m.importWorkspace).toHaveBeenCalledTimes(2);
  });

  it("instance (JSON and raw): a user mismatch keeps the proof for the forced retry", async () => {
    const mismatch = coded("IMPORT_USER_MISMATCH", { diff: { onlyInBackup: [] } });
    const j = await mint("instance.import");
    m.importDb.mockRejectedValueOnce(mismatch);
    // The route edits the payload (multiUserEnabled strip): the digest must not notice.
    const body = { ssoProof: j, settings: { multiUserEnabled: true }, marker: 1 };
    const first = await instImport(body);
    expect(first.status).toBe(409);
    expect(retained(first)).toBe("true");
    expect((await instImport({ ...body, force: true })).status).toBe(200);
    expect((await instImport({ ...body, force: true })).status).toBe(401);
    expect(m.importDb).toHaveBeenCalledTimes(2);

    const r = await mint("instance.import");
    m.importDbStream.mockImplementationOnce(drainThen(mismatch));
    const raw = await rawImport(r, '{"a":1}');
    expect(raw.status).toBe(409);
    expect(retained(raw)).toBe("true");
    m.importDbStream.mockImplementation(drainThen());
    const forced = await rawImport(r, '{"a":1}', { "x-tokenhop-import-force": "true" });
    expect(forced.status).toBe(200);
    expect((await rawImport(r, '{"a":1}')).status).toBe(401);
    expect(m.importDbStream).toHaveBeenCalledTimes(2);
  });

  it("a wrong instance passphrase keeps the proof (raw)", async () => {
    const p = await mint("instance.import");
    m.importDbStream.mockImplementationOnce(drainThen(coded("INSTANCE_PORTABLE_INVALID")));
    const res = await rawImport(p, "{}");
    expect(res.status).toBe(400);
    expect(retained(res)).toBe("true");
  });

  it("a retained proof only works for the same file, and another file burns it", async () => {
    const w = await mint("workspace.import", t.shared.id);
    m.importWorkspace.mockRejectedValueOnce(coded("PASSPHRASE_INVALID"));
    expect(retained(await wsImportData(w, { v: 1 }))).toBe("true");
    const other = await wsImportData(w, { v: 2 });
    expect(other.status).toBe(401);
    expect(retained(other)).toBeNull();
    expect(m.importWorkspace).toHaveBeenCalledTimes(1);
    expect((await wsImportData(w, { v: 1 })).status).toBe(401);

    // Raw: the real import core refuses at end of upload, before it reads the snapshot.
    const r = await mint("instance.import");
    m.importDbStream.mockImplementationOnce(drainThen(coded("INSTANCE_PORTABLE_INVALID")));
    expect(retained(await rawImport(r, '{"a":1}'))).toBe("true");
    const { importDbStream } = await vi.importActual("@/lib/db/snapshot/importSnapshot.js");
    m.importDbStream.mockImplementation(importDbStream);
    const users = db.all("SELECT * FROM users ORDER BY id");
    expect((await rawImport(r, '{"a":2}')).status).toBe(401);
    expect(db.all("SELECT * FROM users ORDER BY id")).toEqual(users);
    expect(slots.peekProofSlot(r)).toBeNull();
  });

  it("a retained proof stays bound to its action and workspace", async () => {
    const fail = async () => {
      const p = await mint("workspace.import", t.shared.id);
      m.importWorkspace.mockRejectedValueOnce(coded("PASSPHRASE_INVALID"));
      expect(retained(await wsImport(p))).toBe("true");
      return p;
    };
    expect((await wsImport(await fail(), t.a.personal)).status).toBe(401);
    expect((await wsExport(await fail())).status).toBe(401);
    expect((await instImport({ ssoProof: await fail(), v: 1 })).status).toBe(401);
    expect(m.exportWorkspace).not.toHaveBeenCalled();
    expect(m.importDb).not.toHaveBeenCalled();
    expect(m.importWorkspace).toHaveBeenCalledTimes(3);
  });

  it("a session version bump voids a retained proof", async () => {
    const p = await mint("workspace.import", t.shared.id);
    m.importWorkspace.mockRejectedValueOnce(coded("PASSPHRASE_INVALID"));
    expect(retained(await wsImport(p))).toBe("true");
    db.run("UPDATE users SET sessionVersion = sessionVersion + 1 WHERE id = ?", [t.a.user.id]);
    t.a.user = { ...t.a.user, sessionVersion: t.a.user.sessionVersion + 1 };
    await auth();
    expect((await wsImport(p)).status).toBe(401);
    expect(m.importWorkspace).toHaveBeenCalledTimes(1);
  });

  it("any other failure still spends the proof", async () => {
    for (const code of ["TRANSFER_FORMAT_INVALID", "TRANSFER_CONFLICT", "FORBIDDEN", undefined]) {
      const p = await mint("workspace.import", t.shared.id);
      m.importWorkspace.mockRejectedValueOnce(coded(code));
      expect(retained(await wsImport(p))).toBeNull();
      expect(slots.peekProofSlot(p)).toBeNull();
    }
  });

  it("wrong passphrases still lock the IP, and the lock does not cost the proof", async () => {
    const p = await mint("workspace.import", t.shared.id);
    m.importWorkspace.mockRejectedValue(coded("PASSPHRASE_INVALID"));
    for (let i = 0; i < 5; i++) expect((await wsImport(p)).status).toBe(400);
    expect((await wsImport(p)).status).toBe(429);
    expect(m.importWorkspace).toHaveBeenCalledTimes(5);
    expect(slots.peekProofSlot(p)).not.toBeNull();
  });

  it("a lock raised after the proof was taken stops the import but keeps the proof", async () => {
    const limiter = await import("@/lib/auth/loginLimiter.js");
    const p = await mint("workspace.import", t.shared.id);
    m.onListWorkspaces = () => {
      if (slots.peekProofSlot(p)) return; // not taken yet
      m.onListWorkspaces = null;
      for (let i = 0; i < 5; i++) limiter.recordLoginFail({ ip: "unknown" });
    };
    const res = await wsImport(p);
    expect(m.onListWorkspaces).toBeNull();
    expect(res.status).toBe(429);
    expect(retained(res)).toBe("true");
    expect(m.importWorkspace).not.toHaveBeenCalled();
    limiter.resetLoginLimiter();
    expect((await wsImport(p)).status).toBe(200);
  });

  it("a stalled raw upload is cancelled at once; without a full read the proof is spent", async () => {
    const { bindProofToStream, rememberTakenProof, retainProofOnFailure } = await import(
      "@/lib/users/ssoProofRetry.js"
    );
    const request = {};
    const slot = { purpose: purposeOf("instance.import"), expiresAt: Date.now() + 60_000 };
    rememberTakenProof(request, "ref", slot);
    const cancel = vi.fn();
    const it = bindProofToStream(request, new ReadableStream({ cancel }))[Symbol.asyncIterator]();
    it.next(); // never answered by the client
    await it.return();
    expect(cancel).toHaveBeenCalledTimes(1);
    const res = retainProofOnFailure(request, coded("PASSPHRASE_INVALID"), new Response());
    expect(retained(res)).toBeNull();
    expect(slots.peekProofSlot("ref")).toBeNull();
  });

  it("is unusable while an attempt is in flight and never outlives its expiry", async () => {
    const p = await mint("workspace.import", t.shared.id);
    const { expiresAt } = slots.peekProofSlot(p);
    let parallel;
    m.importWorkspace.mockImplementationOnce(async () => {
      parallel = await wsImport(p);
      throw coded("PASSPHRASE_INVALID");
    });
    expect(retained(await wsImport(p))).toBe("true");
    expect(parallel.status).toBe(401);
    expect(slots.peekProofSlot(p, expiresAt)).toBeNull();

    const late = await mint("workspace.import", t.shared.id);
    const end = slots.peekProofSlot(late).expiresAt;
    const now = vi.spyOn(Date, "now");
    m.importWorkspace.mockImplementationOnce(async () => {
      now.mockReturnValue(end);
      throw coded("PASSPHRASE_INVALID");
    });
    const res = await wsImport(late);
    now.mockRestore();
    expect(retained(res)).toBeNull();
    expect(slots.peekProofSlot(late, 0)).toBeNull();
  });
});

describe("YAN-1076 proof limiter isolation", () => {
  it("rejected data-transfer proofs lock the proof flow, not password login", async () => {
    const limiter = await import("@/lib/auth/loginLimiter.js");
    const bucket = { ip: "unknown", account: { userId: t.a.user.id } };
    for (let i = 0; i < 5; i++) expect((await instExport(`bogus-${i}`)).status).toBe(401);
    expect(limiter.checkLoginLocks(bucket).locked).toBe(false);
    expect(limiter.checkProofLocks(bucket).locked).toBe(true);
    expect((await instExport("another")).status).toBe(429);
    // The callback refuses too while proof-locked: no result to consume.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
      provider: "oidc",
      purpose: purposeOf("instance.export"),
    });
    expect((await complete()).headers.get("location")).toContain("ssoReauth=failed");
  });
});

describe("proof slot exhaustion and failure redirects", () => {
  it("per-actor cap: one actor cannot exhaust the global store; others unaffected", async () => {
    let accepted = 0;
    let limited = 0;
    for (let i = 0; i < 600; i++) {
      try {
        slots.putProofSlot({ stage: "draft", actorId: t.b.user.id });
        accepted++;
      } catch (err) {
        expect(err.code).toBe("PROOF_RATE_LIMITED");
        limited++;
      }
    }
    expect(accepted).toBeLessThan(10);
    expect(limited).toBeGreaterThan(590);
    expect(() => slots.putProofSlot({ stage: "draft", actorId: t.a.user.id })).not.toThrow();
    const res = proof.proofFailure({ code: "PROOF_RATE_LIMITED" });
    expect(res.status).toBe(429);
  });

  it("a plain user repeatedly beginning never blocks an admin begin (supersede frees slot)", async () => {
    await auth(t.b);
    for (let i = 0; i < 600; i++) {
      await proof
        .beginSsoProof(req("/x", {}), t.b.ctx, {
          provider: "oidc",
          purpose: purposeOf("workspace.export"),
          workspaceId: t.b.personal,
        })
        .catch(() => {}); // not linked: the identity check precedes the slot
    }
    await auth(t.a);
    const first = await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
      provider: "oidc",
      purpose: purposeOf("instance.export"),
    });
    expect(first.status).toBe(200);
    const old = (await slots.openSsoProofState(m.jar.get(slots.SSO_PROOF_COOKIE))).ref;
    expect(slots.peekProofSlot(old)).not.toBeNull();
    for (let i = 0; i < 20; i++) {
      await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
        provider: "oidc",
        purpose: purposeOf("instance.export"),
      });
    }
    expect(slots.peekProofSlot(old)).toBeNull(); // superseded, freed
    const mine = [...(globalThis.__tokenhopSsoProofSlots?.values() ?? [])].filter(
      (x) => x.actorId === t.a.user.id,
    );
    expect(mine).toHaveLength(1);
  });

  it.each(["expired", "missing"])(
    "data purpose with an %s slot redirects to the settings failure path",
    async (kind) => {
      await proof.beginSsoProof(req("/x", {}), t.a.ctx, {
        provider: "oidc",
        purpose: purposeOf("workspace.export"),
        workspaceId: t.shared.id,
      });
      const state = await slots.openSsoProofState(m.jar.get(slots.SSO_PROOF_COOKIE));
      if (kind === "expired") slots.peekProofSlot(state.ref, Date.now() + 301_000);
      else slots.takeProofSlot(state.ref);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect((await complete()).headers.get("location")).toBe(
        "https://hop.test/dashboard/settings?ssoReauth=failed#data",
      );
    },
  );

  it("instance import force denial and IP lock do not burn the proof", async () => {
    // Admin (not owner) forcing a restore is refused before the proof is consumed.
    db.run("UPDATE users SET instanceRole = 'admin' WHERE id = ?", [t.a.user.id]);
    t.a.user = await (await import("@/lib/db/repos/usersRepo.js")).getUserUnscoped(t.a.user.id);
    await auth();
    const p = await mint("instance.import");
    const res = await instImport({ ssoProof: p, passphrase: WS_PASSPHRASE, force: true });
    expect(res.status).toBe(403);
    expect(slots.peekProofSlot(p)).not.toBeNull();
    expect(m.importDb).not.toHaveBeenCalled();
  });
});
