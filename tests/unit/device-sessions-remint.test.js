// YAN-751 critical test 3: every re-mint path keeps the session's `sid` and
// original `exp` (D3), rebinds the row to the new sessionVersion, and never
// resurrects a revoked row. The restricted forced-change flow is the one path
// that mints a fresh row with a fresh 24 h expiry (D7).
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { seedTenancy } from "../setup/tenancyHarness.js";

const ENV = "TOKENHOP_MULTI_USER";
const savedEnv = process.env[ENV];
const PEER = "peer-token-yan-751-remint";
process.env.TOKENHOP_PEER_TOKEN = PEER;
const PW_A = "owner-secret-15+";
const PW_B = "temp-secret-15+";
const PW_NEW = "fresh-secret-15+";

let s; // @/lib/users/session
let db; // @/lib/db/index.js
let jwt; // @/lib/auth/dashboardSession
let mint; // @/lib/users/sessionMint.js
let adapter;
let loginPOST;
let changePOST;
let workspacePOST;
let identityDELETE;
let t;

const jar = vi.hoisted(() => ({ cookies: new Map(), headers: new Headers() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n) => (jar.cookies.has(n) ? { name: n, value: jar.cookies.get(n) } : undefined),
    set: (n, v) => jar.cookies.set(n, v),
    delete: (n) => jar.cookies.delete(n),
  }),
  headers: async () => jar.headers,
}));

async function load() {
  vi.resetModules();
  process.env[ENV] = "on";
  s = await import("@/lib/users/session");
  db = await import("@/lib/db/index.js");
  jwt = await import("@/lib/auth/dashboardSession");
  mint = await import("@/lib/users/sessionMint.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  loginPOST = (await import("@/app/api/auth/login/route.js")).POST;
  changePOST = (await import("@/app/api/auth/change-password/route.js")).POST;
  workspacePOST = (await import("@/app/api/me/workspace/route.js")).POST;
  identityDELETE = (await import("@/app/api/me/identities/[id]/route.js")).DELETE;
}

const post = (url, body, headers = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers: new Headers({ "content-type": "application/json", ...headers }),
    body: JSON.stringify(body),
  });
const peer = { "x-9r-peer-token": PEER, "x-9r-real-ip": "10.8.0.1", host: "localhost" };

const row = (sid) => adapter.get(`SELECT * FROM sessions WHERE id = ?`, [sid]);
const rowCount = (userId) =>
  adapter.get(`SELECT COUNT(*) AS n FROM sessions WHERE userId = ?`, [userId]).n;
const authToken = () => jar.cookies.get("auth_token");
const nowSec = () => Math.floor(Date.now() / 1000);

/** A live session cookie backed by a real row, expiring `ttlSec` from now (default 1 h). */
async function signIn(seeded, ttlSec = 3600) {
  const user = await db.getUserUnscoped(seeded.user.id);
  const exp = nowSec() + ttlSec;
  const sid = randomUUID();
  await db.createSessionUnscoped({
    id: sid,
    userId: user.id,
    sv: user.sessionVersion,
    amr: "pwd",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(exp * 1000).toISOString(),
  });
  const token = await jwt.createDashboardAuthToken(
    { sub: user.id, sv: user.sessionVersion, wid: seeded.personal, amr: ["pwd"], sid },
    exp,
  );
  jar.cookies.set("auth_token", token);
  return { token, sid, exp };
}

/**
 * Run a re-mint and assert the session survived intact: same sid, exp never
 * grown, row rebound to the current sv, no new row, still live and listed.
 */
async function expectRemint(seeded, session, run) {
  const rowsBefore = rowCount(seeded.user.id);
  await run();
  const user = await db.getUserUnscoped(seeded.user.id);
  const next = authToken();
  expect(next).not.toBe(session.token);
  const claims = await jwt.getDashboardAuthSession(next);
  expect(claims.sid).toBe(session.sid);
  expect(claims.exp).toBe(session.exp); // the old exp, never a fresh 24 h
  expect(claims.sv).toBe(user.sessionVersion);
  const stored = row(session.sid);
  expect(stored).toMatchObject({ sv: user.sessionVersion, revokedAt: null });
  expect(stored.expiresAt).toBe(new Date(session.exp * 1000).toISOString());
  expect(rowCount(user.id)).toBe(rowsBefore);
  expect(await s.isLiveSession(next)).toBe(true);
  expect((await db.listSessions(seeded.ctx)).map((r) => r.id)).toEqual([session.sid]);
  return user;
}

afterAll(() => {
  if (savedEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = savedEnv;
});

describe("YAN-751 re-mint keeps sid and exp", () => {
  beforeEach(async () => {
    jar.cookies.clear();
    jar.headers = new Headers();
    await load();
    await db.updateSettings({ requireLogin: true, authMode: "both", ssoType: "oidc" });
    t = await seedTenancy();
    await db.updateUserUnscoped(t.a.user.id, { passwordHash: await bcrypt.hash(PW_A, 4) });
    await db.updateUserUnscoped(t.b.user.id, { passwordHash: await bcrypt.hash(PW_B, 4) });
    globalThis.__tokenhopDeviceSessionCache?.clear();
    globalThis.__tokenhopSessionCache?.clear();
  });

  it("baseline: the real login route mints a sid with a ~24 h exp and a listed row", async () => {
    const res = await loginPOST(
      post("/api/auth/login", { login: "a@tenancy.test", password: PW_A }, peer),
    );
    expect(res.status).toBe(200);
    const claims = await jwt.getDashboardAuthSession(authToken());
    expect(typeof claims.sid).toBe("string");
    expect(Math.abs(claims.exp - (nowSec() + jwt.SESSION_MAX_AGE_SEC))).toBeLessThan(10);
    expect((await db.listSessions(t.a.ctx)).map((r) => r.id)).toEqual([claims.sid]);
  });

  it("fresh login with the same user's cookie supersedes the old row (R7)", async () => {
    const old = await signIn(t.a);
    expect(await s.isLiveSession(old.token)).toBe(true);
    const res = await loginPOST(
      post("/api/auth/login", { login: "a@tenancy.test", password: PW_A }, peer),
    );
    expect(res.status).toBe(200);
    const claims = await jwt.getDashboardAuthSession(authToken());
    expect(claims.sid).not.toBe(old.sid);
    expect(row(old.sid)).toBeUndefined();
    expect(rowCount(t.a.user.id)).toBe(1);
    expect(row(claims.sid)).toMatchObject({ userId: t.a.user.id, revokedAt: null });
    expect(await s.isLiveSession(old.token)).toBe(false);
    expect((await db.listSessions(t.a.ctx)).map((r) => r.id)).toEqual([claims.sid]);
  });

  it("workspace switch: same sid, same exp, wid changed", async () => {
    const session = await signIn(t.a);
    await expectRemint(t.a, session, async () => {
      const res = await workspacePOST(post("/api/me/workspace", { workspaceId: t.shared.id }));
      expect(res.status).toBe(200);
    });
    expect((await jwt.getDashboardAuthSession(authToken())).wid).toBe(t.shared.id);
  });

  it("workspace switch: a failed preference write re-mints the original wid", async () => {
    const session = await signIn(t.a);
    adapter.run(`ALTER TABLE userPreferences RENAME TO userPreferencesBroken`);
    let res;
    try {
      res = await workspacePOST(post("/api/me/workspace", { workspaceId: t.shared.id }));
    } finally {
      adapter.run(`ALTER TABLE userPreferencesBroken RENAME TO userPreferences`);
    }
    expect(res.status).toBe(500);
    const claims = await jwt.getDashboardAuthSession(authToken());
    expect(claims.wid).toBe(t.a.personal);
    expect(claims.sid).toBe(session.sid);
    expect(claims.exp).toBe(session.exp);
    expect(await s.isLiveSession(authToken())).toBe(true);
  });

  it("identity unlink: same sid, same exp, row rebound to the bumped sv", async () => {
    const ida = await db.linkIdentityUnscoped(t.a.user.id, {
      provider: "oidc",
      issuer: "https://idp",
      subject: "sub-a",
    });
    const session = await signIn(t.a);
    await expectRemint(t.a, session, async () => {
      const res = await identityDELETE(
        new NextRequest(`http://localhost/api/me/identities/${ida.id}`, { method: "DELETE" }),
        { params: Promise.resolve({ id: ida.id }) },
      );
      expect(res.status).toBe(200);
    });
  });

  it("change-password with a full session: same sid, same exp (D3)", async () => {
    const session = await signIn(t.a);
    const before = (await db.getUserUnscoped(t.a.user.id)).sessionVersion;
    const user = await expectRemint(t.a, session, async () => {
      const res = await changePOST(
        post("/api/auth/change-password", { currentPassword: PW_A, newPassword: PW_NEW }),
      );
      expect(res.status).toBe(200);
    });
    expect(user.sessionVersion).toBeGreaterThan(before);
  });

  it("owner reset (revokeOwnerSessions): same sid, same exp, other devices die", async () => {
    const other = await signIn(t.a);
    const session = await signIn(t.a, 7200);
    const before = (await db.getUserUnscoped(t.a.user.id)).sessionVersion;
    const user = await expectRemint(t.a, session, () =>
      s.revokeOwnerSessions(post("/api/settings", {})),
    );
    expect(user.sessionVersion).toBeGreaterThan(before);
    expect(await s.isLiveSession(other.token)).toBe(false);
  });

  it("revoked sid: re-mint fails, cookie cleared, workspace 401, row not resurrected", async () => {
    const session = await signIn(t.a);
    // Populate the sid cache so the post-revoke checks prove the cache drop.
    expect(await s.isLiveSession(session.token)).toBe(true);
    expect(await db.revokeSessionUnscoped(session.sid, t.a.user.id)).toBe(true);
    expect(await s.isLiveSession(session.token)).toBe(false);
    const revokedAt = row(session.sid).revokedAt;
    expect(revokedAt).toBeTruthy();

    expect(
      (await workspacePOST(post("/api/me/workspace", { workspaceId: t.shared.id }))).status,
    ).toBe(401);

    const from = await jwt.getDashboardAuthSession(session.token);
    const user = await db.getUserUnscoped(t.a.user.id);
    const claims = { sub: user.id, sv: user.sessionVersion, wid: t.a.personal, amr: ["pwd"] };
    const cookieStore = await (await import("next/headers")).cookies();
    expect(await mint.mintSessionCookie(cookieStore, post("/x", {}), claims, { from })).toBe(false);
    expect(authToken()).toBeUndefined();

    expect(row(session.sid).revokedAt).toBe(revokedAt);
    expect(rowCount(user.id)).toBe(1);
    expect(await db.listSessions(t.a.ctx)).toEqual([]);
  });

  it("mintSessionCookie: from={sid} without a valid exp fails and clears the cookie", async () => {
    const session = await signIn(t.a);
    const user = await db.getUserUnscoped(t.a.user.id);
    const claims = { sub: user.id, sv: user.sessionVersion, wid: t.a.personal, amr: ["pwd"] };
    const cookieStore = await (await import("next/headers")).cookies();
    expect(authToken()).toBe(session.token);
    expect(
      await mint.mintSessionCookie(cookieStore, post("/x", {}), claims, {
        from: { sid: session.sid },
      }),
    ).toBe(false);
    expect(authToken()).toBeUndefined();
    expect(row(session.sid)).toMatchObject({ revokedAt: null });
    expect(rowCount(user.id)).toBe(1);
  });

  it("mintSessionCookie: from={sid, exp in the past} fails", async () => {
    const session = await signIn(t.a);
    const user = await db.getUserUnscoped(t.a.user.id);
    const claims = { sub: user.id, sv: user.sessionVersion, wid: t.a.personal, amr: ["pwd"] };
    const cookieStore = await (await import("next/headers")).cookies();
    const from = { sid: session.sid, sub: user.id, exp: nowSec() - 10 };
    expect(await mint.mintSessionCookie(cookieStore, post("/x", {}), claims, { from })).toBe(false);
    expect(authToken()).toBeUndefined();
  });

  it("mintSessionCookie: a re-mint whose row sv moved since the cookie fails closed (YAN-1220)", async () => {
    const session = await signIn(t.a);
    const from = await jwt.getDashboardAuthSession(session.token);
    // The row was rewritten under the cookie (e.g. a concurrent re-mint).
    adapter.run(`UPDATE sessions SET sv = sv + 5 WHERE id = ?`, [session.sid]);
    const stale = row(session.sid).sv;
    const user = await db.getUserUnscoped(t.a.user.id);
    const claims = { sub: user.id, sv: user.sessionVersion, wid: t.a.personal, amr: ["pwd"] };
    const cookieStore = await (await import("next/headers")).cookies();
    expect(await mint.mintSessionCookie(cookieStore, post("/x", {}), claims, { from })).toBe(false);
    expect(authToken()).toBeUndefined();
    expect(row(session.sid).sv).toBe(stale); // never rebound
  });

  it("workspace switch: a failed pref write after a concurrent sv bump leaves no live cookie", async () => {
    const session = await signIn(t.a);
    const realTx = adapter.transaction.bind(adapter);
    let bumped = false;
    const spy = vi.spyOn(adapter, "transaction").mockImplementation((fn) => {
      // Concurrent sign-out-everywhere lands (outside the tx), then the write fails.
      if (!bumped) {
        bumped = true;
        adapter.run(`UPDATE users SET sessionVersion = sessionVersion + 1 WHERE id = ?`, [
          t.a.user.id,
        ]);
        throw new Error("pref write failed");
      }
      return realTx(fn);
    });
    let res;
    try {
      res = await workspacePOST(post("/api/me/workspace", { workspaceId: t.shared.id }));
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    const token = authToken();
    expect(token === undefined || (await s.isLiveSession(token)) === false).toBe(true);
    expect(token).not.toBe(session.token);
  });

  it("workspace switch: a sv bump after the principal check fails closed (YAN-1218)", async () => {
    const session = await signIn(t.a);
    const { sv } = await jwt.getDashboardAuthSession(session.token);
    const req = post("/api/me/workspace", { workspaceId: t.shared.id });
    // The body is read after the principal check and before the re-mint:
    // land a concurrent sign-out-everywhere right there.
    req.json = async () => {
      await db.bumpSessionVersion(t.a.user.id);
      return { workspaceId: t.shared.id };
    };
    const res = await workspacePOST(req);
    expect(res.status).toBe(401);
    expect(authToken()).toBeUndefined();
    expect(await s.isLiveSession(session.token)).toBe(false);
    expect(row(session.sid).sv).toBe(sv); // never rebound to the bumped sv
  });

  // A concurrent sign-out-everywhere lands right after this flow's own bump: the
  // re-mint must not absorb it by reading the fresher sv (YAN-1220).
  function bumpAgainAfterNextBump() {
    const realRun = adapter.run.bind(adapter);
    let done = false;
    return vi.spyOn(adapter, "run").mockImplementation((sql, params) => {
      const result = realRun(sql, params);
      if (!done && /sessionVersion = sessionVersion \+ 1/.test(sql)) {
        done = true;
        realRun(`UPDATE users SET sessionVersion = sessionVersion + 1 WHERE id = ?`, [t.a.user.id]);
      }
      return result;
    });
  }

  async function expectNoLiveCookie(session) {
    const token = authToken();
    expect(token === undefined || (await s.isLiveSession(token)) === false).toBe(true);
    expect(await s.isLiveSession(session.token)).toBe(false);
  }

  it("identity unlink: a sign-out-everywhere racing the bump leaves no live cookie (YAN-1220)", async () => {
    const ida = await db.linkIdentityUnscoped(t.a.user.id, {
      provider: "oidc",
      issuer: "https://idp",
      subject: "sub-a",
    });
    const session = await signIn(t.a);
    const spy = bumpAgainAfterNextBump();
    let res;
    try {
      res = await identityDELETE(
        new NextRequest(`http://localhost/api/me/identities/${ida.id}`, { method: "DELETE" }),
        { params: Promise.resolve({ id: ida.id }) },
      );
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(200); // the unlink itself committed
    await expectNoLiveCookie(session);
  });

  it("change-password: a sign-out-everywhere before the write never commits the password (YAN-1220)", async () => {
    const session = await signIn(t.a);
    const { sv } = await jwt.getDashboardAuthSession(session.token);
    // Call 1 is the liveness check; call 2 is the route reading the cookie it
    // just validated. Land the bump between that read and the user read.
    const realGet = jwt.getDashboardAuthSession;
    let calls = 0;
    const spy = vi.spyOn(jwt, "getDashboardAuthSession").mockImplementation(async (token) => {
      const claims = await realGet(token);
      if (++calls === 2) await db.bumpSessionVersion(t.a.user.id);
      return claims;
    });
    let res;
    try {
      res = await changePOST(
        post("/api/auth/change-password", { currentPassword: PW_A, newPassword: PW_NEW }),
      );
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(res.status).toBe(401);
    await expectNoLiveCookie(session);
    // The signed-out session must not have changed the password.
    expect(await bcrypt.compare(PW_A, await db.getUserPasswordHashUnscoped(t.a.user.id))).toBe(
      true,
    );
    expect(row(session.sid).sv).toBe(sv);
  });

  it("change-password: a sign-out-everywhere right after the write leaves no live cookie (YAN-1220)", async () => {
    const session = await signIn(t.a);
    const spy = bumpAgainAfterNextBump();
    let res;
    try {
      res = await changePOST(
        post("/api/auth/change-password", { currentPassword: PW_A, newPassword: PW_NEW }),
      );
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(401);
    await expectNoLiveCookie(session);
  });

  it("revokeOwnerSessions: a sign-out-everywhere racing the bump leaves no live cookie (YAN-1220)", async () => {
    const session = await signIn(t.a);
    const spy = bumpAgainAfterNextBump();
    try {
      await s.revokeOwnerSessions(post("/api/settings", {}));
    } finally {
      spy.mockRestore();
    }
    await expectNoLiveCookie(session);
  });

  // The first users-row read after this flow's own transaction committed and
  // before its cookie is written (the claims rebuild) runs `action` first.
  function onReadAfterCommit(action) {
    const realRun = adapter.run.bind(adapter);
    const realGet = adapter.get.bind(adapter);
    const realTx = adapter.transaction.bind(adapter);
    let depth = 0;
    let bumpedInTx = false;
    let state = "idle"; // "armed" once a bumping tx committed, then "done"
    const spies = [
      vi.spyOn(adapter, "transaction").mockImplementation((fn) => {
        depth++;
        try {
          const result = realTx(fn);
          if (depth === 1 && bumpedInTx && state === "idle") state = "armed";
          return result;
        } finally {
          depth--;
          if (depth === 0) bumpedInTx = false;
        }
      }),
      vi.spyOn(adapter, "run").mockImplementation((sql, params) => {
        if (depth > 0 && /sessionVersion = sessionVersion \+ 1/.test(sql)) bumpedInTx = true;
        return realRun(sql, params);
      }),
      vi.spyOn(adapter, "get").mockImplementation((sql, params) => {
        if (state === "armed" && depth === 0 && /FROM users WHERE/.test(sql)) {
          state = "done";
          action();
        }
        return realGet(sql, params);
      }),
    ];
    return {
      fired: () => state === "done",
      restore: () => {
        for (const spy of spies) spy.mockRestore();
      },
    };
  }

  // A sign-out-everywhere landing after the commit: bump sv and drop the cache,
  // as bumpSessionVersion does (YAN-1708).
  const bumpAfterCommit = () =>
    onReadAfterCommit(() => {
      adapter.run(`UPDATE users SET sessionVersion = sessionVersion + 1 WHERE id = ?`, [
        t.a.user.id,
      ]);
      globalThis.__tokenhopSessionCache?.clear();
    });

  /** The claims rebuild after the commit throws once. */
  const throwAfterCommit = () =>
    onReadAfterCommit(() => {
      throw new Error("claims rebuild failed");
    });

  const reboundFlows = [
    [
      "identity unlink",
      async () => {
        const ida = await db.linkIdentityUnscoped(t.a.user.id, {
          provider: "oidc",
          issuer: "https://idp",
          subject: "sub-a",
        });
        return () =>
          identityDELETE(
            new NextRequest(`http://localhost/api/me/identities/${ida.id}`, { method: "DELETE" }),
            { params: Promise.resolve({ id: ida.id }) },
          );
      },
    ],
    [
      "change-password",
      async () => () =>
        changePOST(
          post("/api/auth/change-password", { currentPassword: PW_A, newPassword: PW_NEW }),
        ),
    ],
    ["revokeOwnerSessions", async () => () => s.revokeOwnerSessions(post("/api/settings", {}))],
  ];

  /** The issued cookie carries the row's sv, never the later bump: it is dead. */
  async function expectDeadReboundCookie(session) {
    const token = authToken();
    expect(token).toBeDefined();
    const claims = await jwt.getDashboardAuthSession(token);
    expect(claims.sid).toBe(session.sid);
    expect(claims.sv).toBe(row(session.sid).sv);
    await expectNoLiveCookie(session);
  }

  it.each(reboundFlows)(
    "%s: a sign-out-everywhere after the commit leaves no live cookie (YAN-1708)",
    async (_l, setup) => {
      const run = await setup();
      const session = await signIn(t.a);
      const hook = bumpAfterCommit();
      try {
        await run();
      } finally {
        hook.restore();
      }
      expect(hook.fired()).toBe(true);
      await expectDeadReboundCookie(session);
    },
  );

  it.each(reboundFlows)(
    "%s: a throw after the rebind revokes the rebound row and leaves no live cookie (YAN-1813)",
    async (label, setup) => {
      const run = await setup();
      const session = await signIn(t.a);
      const hook = throwAfterCommit();
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      let outcome;
      try {
        outcome = await run().then(
          (res) => res?.status,
          (err) => err,
        );
      } finally {
        hook.restore();
        errors.mockRestore();
      }
      expect(hook.fired()).toBe(true);
      if (label === "revokeOwnerSessions") {
        expect(outcome).toBeInstanceOf(Error);
        expect(outcome.message).toBe("claims rebuild failed");
      } else {
        expect(outcome).toBe(500);
      }
      expect(row(session.sid).revokedAt).toBeTruthy();
      await expectNoLiveCookie(session);
      expect(await db.listSessions(t.a.ctx)).toEqual([]);
    },
  );

  it.each(reboundFlows)(
    "%s: a failed cookie write in the rebound re-mint revokes the row and leaves no live cookie (YAN-1817)",
    async (label, setup) => {
      const run = await setup();
      const session = await signIn(t.a);
      const written = [];
      const set = vi.spyOn(jar.cookies, "set").mockImplementation((name, value) => {
        written.push({ name, value });
        throw new Error("cookie write failed");
      });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      let outcome;
      try {
        outcome = await run().then(
          (res) => res?.status,
          (err) => err,
        );
      } finally {
        set.mockRestore();
        errors.mockRestore();
      }
      // The one write attempted is the rebound cookie: same sid, the old exp.
      expect(written).toHaveLength(1);
      expect(written[0].name).toBe("auth_token");
      const claims = await jwt.getDashboardAuthSession(written[0].value);
      expect(claims.sid).toBe(session.sid);
      expect(claims.exp).toBe(session.exp);
      if (label === "revokeOwnerSessions") {
        expect(outcome).toBeInstanceOf(Error);
        expect(outcome.message).toBe("cookie write failed");
      } else {
        expect(outcome).toBe(500);
      }
      expect(row(session.sid).revokedAt).toBeTruthy();
      await expectNoLiveCookie(session);
      expect(await db.listSessions(t.a.ctx)).toEqual([]);
    },
  );

  it.each([
    ["a fresh login", () => undefined],
    ["a legacy sid-less adopt", () => ({ sub: t.a.user.id, exp: nowSec() + 3600 })],
  ])(
    "mintSessionCookie: a failed cookie write after %s revokes the new row (YAN-1813)",
    async (_l, mkFrom) => {
      const user = await db.getUserUnscoped(t.a.user.id);
      const claims = { sub: user.id, sv: user.sessionVersion, wid: t.a.personal, amr: ["pwd"] };
      const cookieStore = await (await import("next/headers")).cookies();
      const set = vi.spyOn(jar.cookies, "set").mockImplementation(() => {
        throw new Error("cookie write failed");
      });
      let err;
      try {
        await mint
          .mintSessionCookie(cookieStore, post("/x", {}), claims, { from: mkFrom() })
          .catch((e) => {
            err = e;
          });
      } finally {
        set.mockRestore();
      }
      expect(err?.message).toBe("cookie write failed");
      const rows = adapter.all(`SELECT * FROM sessions WHERE userId = ?`, [user.id]);
      expect(rows).toHaveLength(1);
      expect(rows[0].revokedAt).toBeTruthy();
      expect(await db.listSessions(t.a.ctx)).toEqual([]);
    },
  );

  it("dropReboundSession never throws, nor masks the original error (YAN-1813)", async () => {
    const session = await signIn(t.a);
    const from = await jwt.getDashboardAuthSession(session.token);
    const cookieStore = await (await import("next/headers")).cookies();
    const revoke = vi
      .spyOn(db, "revokeSessionUnscoped")
      .mockRejectedValue(new Error("revoke failed"));
    const del = vi.spyOn(jar.cookies, "delete").mockImplementation(() => {
      throw new Error("cookie delete failed");
    });
    try {
      await expect(mint.dropReboundSession(cookieStore, from)).resolves.toBeUndefined();
      expect(revoke).toHaveBeenCalledWith(session.sid, t.a.user.id);
      const hook = throwAfterCommit();
      try {
        await expect(s.revokeOwnerSessions(post("/api/settings", {}))).rejects.toThrow(
          "claims rebuild failed",
        );
      } finally {
        hook.restore();
      }
      expect(hook.fired()).toBe(true);
      expect(revoke).toHaveBeenCalledTimes(2);
    } finally {
      revoke.mockRestore();
      del.mockRestore();
    }
  });

  it("mintReboundSessionCookie writes the given sv, never the claims' sv (YAN-1708)", async () => {
    const session = await signIn(t.a);
    const from = await jwt.getDashboardAuthSession(session.token);
    const { sessionVersion: sv } = await db.getUserUnscoped(t.a.user.id);
    const claims = { sub: t.a.user.id, sv: sv + 5, wid: t.a.personal, amr: ["pwd"] };
    const cookieStore = await (await import("next/headers")).cookies();
    expect(
      await mint.mintReboundSessionCookie(cookieStore, post("/x", {}), claims, { from, sv }),
    ).toBe(true);
    const next = await jwt.getDashboardAuthSession(authToken());
    expect(next).toMatchObject({ sid: session.sid, exp: session.exp, sv });
    expect(row(session.sid).sv).toBe(sv); // no second rebind
  });

  it.each([
    ["a missing exp", (from) => ({ ...from, exp: undefined }), (claims) => claims],
    ["an expired exp", (from) => ({ ...from, exp: nowSec() - 10 }), (claims) => claims],
    ["refused claims", (from) => from, () => null],
  ])(
    "mintReboundSessionCookie with %s clears the cookie and revokes the row",
    async (_l, mkFrom, mkClaims) => {
      const session = await signIn(t.a);
      const from = mkFrom(await jwt.getDashboardAuthSession(session.token));
      const { sessionVersion: sv } = await db.getUserUnscoped(t.a.user.id);
      const claims = mkClaims({ sub: t.a.user.id, sv, wid: t.a.personal, amr: ["pwd"] });
      const cookieStore = await (await import("next/headers")).cookies();
      expect(
        await mint.mintReboundSessionCookie(cookieStore, post("/x", {}), claims, { from, sv }),
      ).toBe(false);
      expect(authToken()).toBeUndefined();
      expect(row(session.sid).revokedAt).toBeTruthy();
    },
  );

  it("mintReboundSessionCookie refuses claims for another user: cookie cleared, row revoked", async () => {
    const session = await signIn(t.a);
    const from = await jwt.getDashboardAuthSession(session.token);
    const { sessionVersion: sv } = await db.getUserUnscoped(t.b.user.id);
    const claims = { sub: t.b.user.id, sv, wid: t.b.personal, amr: ["pwd"] };
    const cookieStore = await (await import("next/headers")).cookies();
    expect(
      await mint.mintReboundSessionCookie(cookieStore, post("/x", {}), claims, { from, sv }),
    ).toBe(false);
    expect(authToken()).toBeUndefined();
    expect(row(session.sid).revokedAt).toBeTruthy();
  });

  it("revokeOwnerSessions: claims refused after the rebind clear the cookie and revoke the row", async () => {
    const session = await signIn(t.a);
    // Rotation owed without a bump: the rebind matches, then sessionClaims refuses.
    adapter.run(`UPDATE users SET mustChangePassword = 1 WHERE id = ?`, [t.a.user.id]);
    globalThis.__tokenhopSessionCache?.clear();
    await s.revokeOwnerSessions(post("/api/settings", {}));
    expect(authToken()).toBeUndefined();
    expect(row(session.sid).revokedAt).toBeTruthy();
  });

  it("mintSessionCookie: a sub-less re-mint of a user-bound session fails and clears", async () => {
    const session = await signIn(t.a);
    const from = await jwt.getDashboardAuthSession(session.token);
    const cookieStore = await (await import("next/headers")).cookies();
    expect(
      await mint.mintSessionCookie(cookieStore, post("/x", {}), { authenticated: true }, { from }),
    ).toBe(false);
    expect(authToken()).toBeUndefined();
    expect(rowCount(t.a.user.id)).toBe(1);
  });

  it("restricted forced-change flow mints a fresh row with a fresh ~24 h exp (D7)", async () => {
    await db.setUserPasswordUnscoped(t.b.user.id, {
      passwordHash: await bcrypt.hash(PW_B, 4),
      mustChangePassword: true,
    });
    expect(rowCount(t.b.user.id)).toBe(0);
    const login = await loginPOST(
      post("/api/auth/login", { login: "b@tenancy.test", password: PW_B }, peer),
    );
    expect(login.status).toBe(403);
    expect(authToken()).toBeUndefined();
    expect(jar.cookies.get("password_change_token")).toBeTruthy();
    expect(rowCount(t.b.user.id)).toBe(0); // the challenge itself is not a session

    const res = await changePOST(
      post("/api/auth/change-password", { currentPassword: PW_B, newPassword: PW_NEW }),
    );
    expect(res.status).toBe(200);
    const claims = await jwt.getDashboardAuthSession(authToken());
    expect(typeof claims.sid).toBe("string");
    expect(Math.abs(claims.exp - (nowSec() + jwt.SESSION_MAX_AGE_SEC))).toBeLessThan(10);
    const user = await db.getUserUnscoped(t.b.user.id);
    expect(row(claims.sid)).toMatchObject({
      userId: user.id,
      sv: user.sessionVersion,
      revokedAt: null,
    });
    expect(rowCount(user.id)).toBe(1);
    expect((await db.listSessions(t.b.ctx)).map((r) => r.id)).toEqual([claims.sid]);
  });
});
