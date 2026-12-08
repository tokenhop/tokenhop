// YAN-3370: `grants list` / `grants revoke` against a loopback stub server.
// Real client + real command; no real HOME (tests/vitest.config.js isolates it).
import http from "node:http";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const P = (rel) => require.resolve(`../../cli/src/cli/${rel}`);

let server;
let captured;
let routes;
let out;
let err;

beforeEach(async () => {
  captured = [];
  routes = {};
  out = [];
  err = [];
  vi.spyOn(console, "log").mockImplementation((...a) => out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a) => err.push(a.join(" ")));
  server = http.createServer((req, res) => {
    captured.push({
      method: req.method,
      url: req.url,
      token: req.headers["x-tokenhop-cli-token"],
    });
    const route = routes[`${req.method}${req.url}`] ?? { status: 404, body: {} };
    res.writeHead(route.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(route.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

const port = () => String(server.address().port);
function load() {
  for (const rel of [
    "api/client.js",
    "api/grantsClient.js",
    "commands/grants.js",
    "commands/_runApi.js",
  ]) {
    delete require.cache[P(rel)];
  }
  return require(P("commands/grants.js"));
}

const GRANTS = [
  { id: "g1", workspaceId: "ws-team", allowedModels: null, rpm: 60, revokedAt: null },
  { id: "g2", userId: "u2", allowedModels: ["openai/gpt-4o"], revokedAt: "2026-12-01T00:00:00Z" },
];

it("lists active grants by default and all with --all", async () => {
  routes["GET/api/providers/conn%2F1/grants"] = { status: 200, body: { grants: GRANTS } };
  const { run } = load();
  expect(await run(["list", "conn/1", "--port", port()])).toBe(0);
  expect(captured[0].token).toBeTruthy();
  const text = out.join("\n");
  expect(text).toContain("workspace:ws-team");
  expect(text).not.toContain("user:u2");

  out.length = 0;
  expect(await run(["list", "conn/1", "--all", "--json", "--port", port()])).toBe(0);
  expect(JSON.parse(out.join("\n")).grants.map((g) => g.id)).toEqual(["g1", "g2"]);
});

it("says so when a connection is not shared", async () => {
  routes["GET/api/providers/c1/grants"] = { status: 200, body: { grants: [GRANTS[1]] } };
  const { run } = load();
  expect(await run(["list", "c1", "--port", port()])).toBe(0);
  expect(out.join("\n")).toContain("Not shared.");
});

it("revokes through DELETE and reports route errors", async () => {
  routes["DELETE/api/providers/c1/grants/g1"] = {
    status: 200,
    body: { grant: { id: "g1", revokedAt: "2026-12-08T00:00:00Z" } },
  };
  const { run } = load();
  expect(await run(["revoke", "c1", "g1", "--port", port()])).toBe(0);
  expect(captured.at(-1)).toMatchObject({ method: "DELETE", url: "/api/providers/c1/grants/g1" });
  expect(out.join("\n")).toContain("Revoked g1.");

  routes["DELETE/api/providers/c1/grants/gx"] = {
    status: 404,
    body: { error: "Grant not found", code: "not_found" },
  };
  expect(await run(["revoke", "c1", "gx", "--port", port()])).toBe(1);
  expect(err.join("\n")).toContain("Grant not found");
});

it("rejects bad usage locally without a request", async () => {
  const { run } = load();
  expect(await run(["revoke", "c1", "--port", port()])).toBe(1);
  expect(await run(["share", "c1", "--port", port()])).toBe(1);
  expect(captured).toHaveLength(0);
  expect(await run(["--help"])).toBe(0);
});

it("formats a grant row", () => {
  const { grantRow } = load();
  expect(grantRow(GRANTS[0])).toEqual({
    id: "g1",
    grantee: "workspace:ws-team",
    models: "all",
    rpm: 60,
    tpm: "-",
    status: "active",
  });
  expect(grantRow(GRANTS[1])).toMatchObject({ grantee: "user:u2", models: 1, status: "revoked" });
});
