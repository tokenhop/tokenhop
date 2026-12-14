// YAN-910: explicit per-key "reset to instance defaults" for workspace map
// settings. Clears pinned copies written before per-entry inheritance
// (YAN-770) without touching the instance or other keys.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { callRoute, seedTenancy } from "../setup/tenancyHarness.js";

const jar = vi.hoisted(() => ({ cookie: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name) => {
      const match = jar.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
      return match ? { name, value: match[1] } : undefined;
    },
    set: () => {},
    delete: () => {},
  }),
  headers: async () => new Headers(jar.cookie ? { cookie: jar.cookie } : {}),
}));

async function as(user, handler, url, opts = {}) {
  const { createDashboardAuthToken } = await import("@/lib/auth/dashboardSession.js");
  const token = await createDashboardAuthToken({
    sub: user.user.id,
    sv: user.user.sessionVersion,
    wid: user.personal,
  });
  jar.cookie = `auth_token=${token}`;
  try {
    return await callRoute(handler, url, { as: user, ...opts });
  } finally {
    jar.cookie = "";
  }
}

const ENV = "TOKENHOP_MULTI_USER";
const savedEnv = process.env[ENV];

let db;
let repo;
let adapter;

async function load(state) {
  vi.resetModules();
  process.env[ENV] = state;
  db = await import("@/lib/db/index.js");
  repo = await import("@/lib/db/repos/workspaceSettingsRepo.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
}

afterAll(() => {
  if (savedEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = savedEnv;
});

describe("workspace map reset (switch on)", () => {
  let t;
  let route;
  const del = (user, wsId, key) =>
    as(user, route.DELETE, `/api/workspaces/${wsId}/settings?key=${key}`, {
      method: "DELETE",
      params: { id: wsId },
    });

  beforeEach(async () => {
    await load("on");
    await db.updateSettings({
      requireLogin: true,
      providerStrategies: { a: { fallbackStrategy: "weighted" }, b: { fallbackStrategy: "x" } },
    });
    t = await seedTenancy();
    adapter.run(`DELETE FROM workspaceSettings`);
    // A pinned copy of the whole instance map, as written before YAN-770,
    // plus an unrelated workspace key that must survive the reset.
    await repo.updateWorkspaceSettings(t.a.ctx, t.shared.id, {
      providerStrategies: { a: { fallbackStrategy: "weighted" }, b: { fallbackStrategy: "x" } },
      fallbackStrategy: "round-robin",
    });
    route = await import("@/app/api/workspaces/[id]/settings/route.js");
  });

  it("drops only that key, so later instance changes reach the workspace again", async () => {
    const res = await del(t.a, t.shared.id, "providerStrategies");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).not.toHaveProperty("providerStrategies");
    expect(body.data.fallbackStrategy).toBe("round-robin");

    await db.updateSettings({
      providerStrategies: { a: { fallbackStrategy: "fusion" }, b: { fallbackStrategy: "y" } },
    });
    const eff = await db.getEffectivePreferences({ ...t.a.ctx, activeWorkspaceId: t.shared.id });
    expect(eff.providerStrategies).toEqual({
      a: { fallbackStrategy: "fusion" },
      b: { fallbackStrategy: "y" },
    });
    // Instance row is untouched by the reset.
    expect((await db.getSettings()).providerStrategies.b).toEqual({ fallbackStrategy: "y" });
  });

  it("is a no-op for a key the workspace doesn't hold", async () => {
    const before = (await repo.getWorkspaceSettings(t.a.ctx, t.shared.id)).updatedAt;
    const res = await del(t.a, t.shared.id, "quotaVisibility");
    expect(res.status).toBe(200);
    expect((await repo.getWorkspaceSettings(t.a.ctx, t.shared.id)).updatedAt).toBe(before);
  });

  it("rejects non-map keys and a missing key", async () => {
    expect((await del(t.a, t.shared.id, "fallbackStrategy")).status).toBe(400);
    expect((await del(t.a, t.shared.id, "comboStrategies")).status).toBe(400);
    expect((await del(t.a, t.shared.id, "")).status).toBe(400);
  });

  it("requires workspace.preferences.manage and membership", async () => {
    // B is a plain member of the shared workspace.
    expect((await del(t.b, t.shared.id, "providerStrategies")).status).toBe(403);
    // A is not a member of B's personal workspace.
    expect((await del(t.a, t.b.personal, "providerStrategies")).status).toBe(404);
    const row = await repo.getWorkspaceSettings(t.a.ctx, t.shared.id);
    expect(row.data).toHaveProperty("providerStrategies");
  });

  it("repo refuses keys outside MAP_KEYS", async () => {
    await expect(
      repo.clearWorkspaceMapKey(t.a.ctx, t.shared.id, "fallbackStrategy"),
    ).rejects.toThrow(/map setting/);
  });
});

describe("switch off", () => {
  it("hides the route", async () => {
    await load("off");
    const route = await import("@/app/api/workspaces/[id]/settings/route.js");
    const res = await callRoute(
      route.DELETE,
      "/api/workspaces/missing/settings?key=providerStrategies",
      { method: "DELETE", params: { id: "missing" } },
    );
    expect(res.status).toBe(404);
  });
});
