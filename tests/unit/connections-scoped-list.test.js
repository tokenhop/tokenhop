// YAN-2489: the scoped connection lists check membership before credential key
// work, re-check after the key load yields, and share connectionFilter.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { denied, seedTenancy } from "../setup/tenancyHarness.js";

const ENV = "TOKENHOP_MULTI_USER";
const savedEnv = process.env[ENV];

// Wrap the real prepareCredentialCtx: count calls and run an optional hook
// while the (async) key load is in flight.
const prep = vi.hoisted(() => ({ calls: 0, during: null }));
vi.mock("@/lib/db/helpers/connectionCredentialCtx.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    prepareCredentialCtx: async (db) => {
      prep.calls += 1;
      const out = await real.prepareCredentialCtx(db);
      if (prep.during) prep.during(db);
      return out;
    },
  };
});

let db;
let t;

const apiKeyConn = (name, extra = {}) => ({
  provider: "openai",
  authType: "apikey",
  name,
  apiKey: `sk-${name}`,
  ...extra,
});

afterAll(() => {
  if (savedEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = savedEnv;
});

beforeEach(async () => {
  vi.resetModules();
  process.env[ENV] = "on";
  db = await import("@/lib/db/index.js");
  const a = await (await import("@/lib/db/driver.js")).getAdapter();
  a.run(`DELETE FROM providerConnections`);
  t = await seedTenancy();
  prep.calls = 0;
  prep.during = null;
});

describe("listConnections ordering", () => {
  it("rejects a non-member before preparing the credential context", async () => {
    expect(await denied(db.listConnections(t.b.ctx, t.a.personal))).toBe(true);
    expect(prep.calls).toBe(0);
  });

  it("denies a member whose membership is revoked during the key load", async () => {
    await db.createConnection(t.a.ctx, t.shared.id, apiKeyConn("shared"));
    expect((await db.listConnections(t.b.ctx, t.shared.id)).length).toBe(1);
    prep.during = (adapter) =>
      adapter.run(`DELETE FROM memberships WHERE workspaceId = ? AND userId = ?`, [
        t.shared.id,
        t.b.user.id,
      ]);
    expect(await denied(db.listConnections(t.b.ctx, t.shared.id))).toBe(true);
  });
});

describe("scoped lists share connectionFilter", () => {
  it("both lists apply provider and isActive (including false) filters", async () => {
    const on = await db.createConnection(t.a.ctx, t.a.personal, apiKeyConn("on"));
    const off = await db.createConnection(
      t.a.ctx,
      t.a.personal,
      apiKeyConn("off", { isActive: false }),
    );
    await db.createConnection(t.a.ctx, t.a.personal, apiKeyConn("other", { provider: "groq" }));
    const repo = await import("@/lib/db/repos/connectionsScopedRepo.js");
    for (const list of [repo.listConnections, repo.listConnectionsMetadata]) {
      const ids = async (filter) => (await list(t.a.ctx, t.a.personal, filter)).map((r) => r.id);
      expect(await ids({ provider: "openai", isActive: true })).toEqual([on.id]);
      expect(await ids({ provider: "openai", isActive: false })).toEqual([off.id]);
      expect((await ids({})).length).toBe(3);
    }
  });
});
