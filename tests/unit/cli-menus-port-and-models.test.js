// YAN-3514: the Settings menu shows the real --port, the Providers menu lists
// no removed provider and reads models from the running gateway, and --help
// names every early-dispatch command.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const CLI = require.resolve("../../cli/cli.js");
const SETTINGS = require.resolve("../../cli/src/cli/menus/settings.js");
const PROVIDERS = require.resolve("../../cli/src/cli/menus/providers.js");
const MENU_HELPER = require.resolve("../../cli/src/cli/utils/menuHelper.js");
const API = require.resolve("../../cli/src/cli/api/client.js");

const menuHelper = require(MENU_HELPER);
const api = require(API);
const originals = { menuHelper: { ...menuHelper }, api: { ...api } };

let captured;
beforeEach(() => {
  captured = [];
  menuHelper.showMenuWithBack = async (config) => captured.push(config);
  menuHelper.showListMenu = async (config) => captured.push(config);
  delete require.cache[SETTINGS];
  delete require.cache[PROVIDERS];
});
afterEach(() => {
  Object.assign(menuHelper, originals.menuHelper);
  Object.assign(api, originals.api);
  delete require.cache[SETTINGS];
  delete require.cache[PROVIDERS];
});

describe("Settings menu endpoint", () => {
  it("shows the local endpoint on the launcher's port", async () => {
    const { showSettingsMenu } = require(SETTINGS);
    await showSettingsMenu(3000, ["Settings"]);
    const header = await captured[0].headerContent({ tunnel: {}, settings: {} });
    expect(header).toContain("http://localhost:3000/v1");
    expect(header).not.toContain("20128");
  });
});

describe("Providers menu", () => {
  async function openProvidersMenu() {
    api.getProviders = async () => ({ success: true, data: { connections: [] } });
    api.getProviderNodes = async () => ({ success: true, data: { nodes: [] } });
    const { showProvidersMenu } = require(PROVIDERS);
    await showProvidersMenu(["Providers"]);
    return captured[0];
  }

  it("does not list the removed Qwen Code provider", async () => {
    const menu = await openProvidersMenu();
    const data = { counts: {}, connections: [], nodeCount: 0 };
    const labels = menu.items.map((item) => item.label(data));
    expect(labels.some((l) => /Qwen Code/.test(l))).toBe(false);
    expect(labels.some((l) => /Claude Code/.test(l))).toBe(true);
  });

  it("reads the provider's models from the gateway's /api/models catalog", async () => {
    api.getModels = async () => ({
      success: true,
      data: {
        models: [
          { provider: "cc", model: "live-model", routedModel: "cc/live-model" },
          { provider: "cx", model: "other", routedModel: "cx/other" },
        ],
      },
    });
    const menu = await openProvidersMenu();
    const claude = menu.items.find((item) => item.provider?.id === "claude");
    await claude.action({ connections: [] });
    const header = await captured[1].headerContent();
    expect(header).toContain("cc/live-model");
    expect(header).not.toContain("cx/other");
  });

  it("says no models are available when the gateway call fails", async () => {
    api.getModels = async () => ({ success: false, error: "down" });
    const menu = await openProvidersMenu();
    const claude = menu.items.find((item) => item.provider?.id === "claude");
    await claude.action({ connections: [] });
    expect(await captured[1].headerContent()).toContain("No models available");
  });
});

describe("models client", () => {
  it("scopes the /api/models catalog to the selected workspace", async () => {
    const http = await import("node:http");
    const urls = [];
    const server = http.createServer((req, res) => {
      urls.push(req.url);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ models: [] }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      api.configure({ host: "127.0.0.1", port: server.address().port, protocol: "http:" });
      api.setSelectedWorkspace("ws-2");
      await api.getModels();
      api.setSelectedWorkspace(undefined);
      await api.getModels();
    } finally {
      api.setSelectedWorkspace(undefined);
      await new Promise((resolve) => server.close(resolve));
    }
    expect(urls).toEqual(["/api/models?workspaceId=ws-2", "/api/models"]);
  });
});

describe("launcher --help", () => {
  const source = fs.readFileSync(CLI, "utf8");
  const help = source.slice(source.indexOf("Usage: "), source.indexOf("process.exit(0)"));

  it.each([
    "users list",
    "workspaces list",
    "keys list",
    "keys create",
    "keys revoke",
    "auth reset-mode",
  ])("names %s", (command) => {
    expect(help).toContain(command);
  });

  it("no longer advertises --no-browser", () => {
    expect(help).not.toContain("--no-browser");
  });
});
