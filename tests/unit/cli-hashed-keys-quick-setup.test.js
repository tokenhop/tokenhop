// YAN-3513: the home header and CLI Tools Quick Setup read keys through the
// key context, so hashed storage gets its workspaceId and is never asked for
// a raw key it cannot return. Loopback stub server only.
import http from "node:http";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const P = (rel) => require.resolve(`../../cli/src/cli/${rel}`);

let server;
let captured;
let routes;

const start = () =>
  new Promise((resolve) => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        captured.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
        const route = routes[`${req.method}${req.url}`] ?? { status: 404, body: {} };
        res.writeHead(route.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(route.body ?? {}));
      });
    });
    server.listen(0, "127.0.0.1", resolve);
  });

const port = () => server.address().port;

const STATUS_ON = {
  multiUserActive: true,
  principal: { workspaces: [{ id: "w2", name: "Default", isDefault: true }] },
};
const HASHED_CTX = (overrides = {}) => ({
  storage: "hashed",
  workspaceId: "w2",
  canCreate: true,
  canManage: true,
  canCreateService: false,
  ...overrides,
});

// CJS modules: purge the cache, patch utils/input before the menus destructure it.
function load({ confirm, prompt } = {}) {
  for (const key of Object.keys(require.cache)) {
    if (key.includes("/cli/src/cli/")) delete require.cache[key];
  }
  const input = require(P("utils/input.js"));
  input.confirm = confirm ?? vi.fn(async () => true);
  input.prompt = prompt ?? vi.fn(async () => "");
  input.pause = vi.fn(async () => {});
  const api = require(P("api/client.js"));
  api.configure({ host: "127.0.0.1", port: port(), protocol: "http:" });
  return {
    input,
    workspace: require(P("api/workspaceSelection.js")),
    keyScope: require(P("utils/keyScope.js")),
    cliTools: require(P("menus/cliTools.js")).__test__,
    renderHeader: require(P("terminalUI.js")).__test__.renderHeader,
  };
}

async function multiUserOn(loaded, ctx = HASHED_CTX()) {
  routes["GET/api/auth/status"] = { status: 200, body: STATUS_ON };
  routes["GET/api/keys/context?workspaceId=w2"] = { status: 200, body: ctx };
  await loaded.workspace.loadMultiUserState();
}

const urls = () => captured.map((c) => `${c.method} ${c.url}`);

beforeEach(async () => {
  captured = [];
  routes = {};
  vi.spyOn(console, "log").mockImplementation(() => {});
  await start();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

describe("listKeys (home header)", () => {
  it("hashed storage lists the selected workspace's usable keys", async () => {
    const loaded = load();
    await multiUserOn(loaded);
    routes["GET/api/keys?workspaceId=w2"] = {
      status: 200,
      body: {
        storage: "hashed",
        keys: [
          { id: "k1", name: "ci", prefix: "sk-abcd…wxyz" },
          { id: "k2", name: "old", prefix: "sk-dead…beef", revokedAt: "2026-01-01T00:00:00Z" },
        ],
      },
    };
    const result = await loaded.keyScope.listKeys();
    expect(result).toMatchObject({ success: true, hashed: true });
    expect(result.keys.map((k) => k.id)).toEqual(["k1"]);
    expect(urls()).toContain("GET /api/keys?workspaceId=w2");
    expect(urls()).not.toContain("GET /api/keys");
  });

  it("hashed storage lists a member's own keys", async () => {
    const loaded = load();
    await multiUserOn(loaded, HASHED_CTX({ canManage: false }));
    routes["GET/api/keys?workspaceId=w2"] = {
      status: 200,
      body: { storage: "hashed", keys: [{ id: "k3", name: "mine", prefix: "sk-mine…0001" }] },
    };
    const result = await loaded.keyScope.listKeys();
    expect(result.keys.map((k) => k.id)).toEqual(["k3"]);
  });

  it("hashed storage for a viewer makes no list request", async () => {
    const loaded = load();
    await multiUserOn(loaded, HASHED_CTX({ canManage: false, canCreate: false }));
    const result = await loaded.keyScope.listKeys();
    expect(result).toMatchObject({ success: true, keys: [] });
    expect(urls().some((u) => u.startsWith("GET /api/keys?"))).toBe(false);
  });

  it("a failed key context yields an error, not a throw", async () => {
    const loaded = load();
    routes["GET/api/keys/context"] = { status: 500, body: { error: "boom" } };
    expect(await loaded.keyScope.listKeys()).toEqual({ success: false, error: "boom" });
    const resolved = await loaded.cliTools.resolveApiKey("Codex CLI");
    expect(resolved.error).toMatch(/Failed to fetch key context: boom/);
  });

  it("legacy storage keeps the pristine collection request", async () => {
    const loaded = load();
    routes["GET/api/keys/context"] = { status: 401, body: { error: "Unauthorized" } };
    routes["GET/api/keys"] = { status: 200, body: { keys: [{ id: "k1", key: "sk-raw" }] } };
    const result = await loaded.keyScope.listKeys();
    expect(result).toMatchObject({ success: true, hashed: false });
    expect(result.keys[0].key).toBe("sk-raw");
  });

  it("header shows the hashed key prefix and name, legacy the raw key", () => {
    const { renderHeader } = load();
    const hashed = renderHeader(20128, [{ id: "k1", name: "ci", prefix: "sk-abcd…wxyz" }], {});
    expect(hashed).toContain("sk-abcd…wxyz (ci)");
    expect(hashed).not.toContain("undefined");
    const legacy = renderHeader(20128, [{ id: "k1", key: "sk-raw" }], {});
    expect(legacy).toContain("sk-raw");
  });
});

describe("resolveApiKey (CLI Tools Quick Setup)", () => {
  it("hashed storage creates a personal key in the selected workspace", async () => {
    const loaded = load({ confirm: vi.fn(async () => true) });
    await multiUserOn(loaded);
    routes["POST/api/keys?workspaceId=w2"] = {
      status: 200,
      body: { key: "sk-new", id: "k9", storage: "hashed" },
    };
    const result = await loaded.cliTools.resolveApiKey("Codex CLI");
    expect(result).toEqual({ key: "sk-new" });
    const post = captured.find((c) => c.method === "POST");
    expect(post.url).toBe("/api/keys?workspaceId=w2");
    expect(post.body).toEqual({ type: "user", name: "Codex CLI (Quick Setup)" });
    expect(urls()).not.toContain("GET /api/keys");
  });

  it("hashed storage takes a pasted key when the user declines to create one", async () => {
    const loaded = load({
      confirm: vi.fn(async () => false),
      prompt: vi.fn(async () => "  sk-pasted  "),
    });
    await multiUserOn(loaded);
    expect(await loaded.cliTools.resolveApiKey("Codex CLI")).toEqual({ key: "sk-pasted" });
    expect(captured.some((c) => c.method === "POST")).toBe(false);
  });

  it("hashed storage without create rights only offers a paste", async () => {
    const confirm = vi.fn(async () => true);
    const loaded = load({ confirm, prompt: vi.fn(async () => "") });
    await multiUserOn(loaded, HASHED_CTX({ canCreate: false }));
    const result = await loaded.cliTools.resolveApiKey("Codex CLI");
    expect(result.error).toMatch(/No API key available/);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("prompt: false never asks or creates a key under hashed storage", async () => {
    const confirm = vi.fn(async () => true);
    const prompt = vi.fn(async () => "sk-x");
    const loaded = load({ confirm, prompt });
    await multiUserOn(loaded);
    const result = await loaded.cliTools.resolveApiKey("Claude Code", { prompt: false });
    expect(result.error).toMatch(/run Quick Setup/);
    expect(confirm).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(captured.some((c) => c.method === "POST")).toBe(false);
  });

  it("a create response without a key is an error", async () => {
    const loaded = load({ confirm: vi.fn(async () => true) });
    await multiUserOn(loaded);
    routes["POST/api/keys?workspaceId=w2"] = { status: 200, body: { id: "k9" } };
    const result = await loaded.cliTools.resolveApiKey("Codex CLI");
    expect(result.error).toMatch(/no key returned/);
  });

  it("legacy storage uses the first saved raw key", async () => {
    const loaded = load();
    routes["GET/api/keys/context"] = { status: 401, body: { error: "Unauthorized" } };
    routes["GET/api/keys"] = { status: 200, body: { keys: [{ id: "k1", key: "sk-first" }] } };
    expect(await loaded.cliTools.resolveApiKey("Claude Code")).toEqual({ key: "sk-first" });
  });

  it("tool Quick Setup creates no key when the model pick is cancelled", async () => {
    const loaded = load();
    await multiUserOn(loaded);
    const tool = { ...loaded.cliTools.TOOLS[0], pick: async () => null };
    await loaded.cliTools.toolQuickSetup(tool, port());
    expect(captured.some((c) => c.method === "POST")).toBe(false);
  });
});
