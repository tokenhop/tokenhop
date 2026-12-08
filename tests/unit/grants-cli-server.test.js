// YAN-3370: the owner CLI principal may list (GET) and revoke (DELETE) a
// connection's grants; grant creation (POST) stays browser-session only.
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { seedTenancy } from "../setup/tenancyHarness.js";

const savedEnv = process.env.TOKENHOP_MULTI_USER;
const PEER = "grants-cli-server-peer";
const NOW = "2026-01-01T00:00:00.000Z";
const jar = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => jar.headers,
}));

let routes, tenancy, adapter, grant, cliToken;

beforeEach(async () => {
  vi.resetModules();
  process.env.TOKENHOP_MULTI_USER = "on";
  process.env.TOKENHOP_PEER_TOKEN = PEER;
  const db = await import("@/lib/db/index.js");
  const cli = await import("@/lib/auth/cliToken.js");
  await db.updateSettings({ requireLogin: true });
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  for (const t of ["connectionGrants", "auditEvents", "providerConnections"]) {
    adapter.run(`DELETE FROM ${t}`);
  }
  tenancy = await seedTenancy();
  adapter.run(
    `INSERT INTO providerConnections(id, provider, authType, name, isActive, data, createdAt, updatedAt, workspaceId)
     VALUES('c1', 'openai', 'apikey', 'c1', 1, '{}', ?, ?, ?)`,
    [NOW, NOW, tenancy.a.personal],
  );
  const { createGrant } = await import("@/lib/db/repos/connectionGrantsRepo.js");
  grant = await createGrant(tenancy.a.ctx, { connectionId: "c1", userId: tenancy.b.user.id });
  routes = {
    manage: await import("@/app/api/providers/[id]/grants/route.js"),
    revoke: await import("@/app/api/providers/[id]/grants/[grantId]/route.js"),
  };
  cliToken = await cli.getCliToken();
  jar.headers = new Headers({
    [cli.CLI_TOKEN_HEADER]: cliToken,
    "x-9r-peer-token": PEER,
    "x-9r-real-ip": "127.0.0.1",
  });
});

afterAll(() => {
  if (savedEnv === undefined) delete process.env.TOKENHOP_MULTI_USER;
  else process.env.TOKENHOP_MULTI_USER = savedEnv;
});

function call(handler, path, method = "GET", body, params = {}) {
  const headers = new Headers(jar.headers);
  if (body !== undefined) headers.set("content-type", "application/json");
  return handler(
    new NextRequest(`http://localhost${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  );
}

it("pins the grants rows as owner-CLI admitted", async () => {
  const { resolveRoutePolicy } = await import("@/lib/auth/routePolicy.js");
  for (const [path, method] of [
    ["/api/providers/c/grants", "GET"],
    ["/api/providers/c/grants/g", "DELETE"],
  ]) {
    expect(resolveRoutePolicy(path, method)).toMatchObject({
      cliAllowed: true,
      alwaysProtected: true,
      multiUserOnly: true,
    });
  }
});

it("lists and revokes as the owner CLI, with an audit row", async () => {
  const list = await call(routes.manage.GET, "/api/providers/c1/grants", "GET", undefined, {
    id: "c1",
  });
  expect(list.status).toBe(200);
  expect((await list.json()).grants.map((g) => g.id)).toEqual([grant.id]);

  const res = await call(
    routes.revoke.DELETE,
    `/api/providers/c1/grants/${grant.id}`,
    "DELETE",
    undefined,
    { id: "c1", grantId: grant.id },
  );
  expect(res.status).toBe(200);
  expect((await res.json()).grant.revokedAt).toBeTruthy();
  const audit = adapter.all("SELECT action, via FROM auditEvents WHERE action = ?", [
    "connectionGrant.revoke",
  ]);
  expect(audit).toEqual([{ action: "connectionGrant.revoke", via: "cli" }]);
});

it("keeps grant creation browser-session only and refuses a wrong token", async () => {
  const create = await call(
    routes.manage.POST,
    "/api/providers/c1/grants",
    "POST",
    { workspaceId: tenancy.shared.id },
    { id: "c1" },
  );
  expect(create.status).toBe(401);

  jar.headers.set("x-tokenhop-cli-token", "wrong");
  jar.headers.set("x-9r-cli-token", "wrong");
  const list = await call(routes.manage.GET, "/api/providers/c1/grants", "GET", undefined, {
    id: "c1",
  });
  expect(list.status).toBe(401);
  const revoke = await call(
    routes.revoke.DELETE,
    `/api/providers/c1/grants/${grant.id}`,
    "DELETE",
    undefined,
    { id: "c1", grantId: grant.id },
  );
  expect(revoke.status).toBe(401);
});
