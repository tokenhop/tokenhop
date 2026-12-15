// CLI-tool status (GET) must read JSONC configs the same way Apply does
// (YAN-3505): a `//` comment must not turn a configured card into "not
// configured", and a string value holding ",}" must come back unchanged.
// HOME is a per-file temp dir (tests/setup), so nothing touches the real home.
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

import * as opencode from "@/app/api/cli-tools/opencode-settings/route.js";
import * as droid from "@/app/api/cli-tools/droid-settings/route.js";
import * as copilot from "@/app/api/cli-tools/copilot-settings/route.js";
import * as openclaw from "@/app/api/cli-tools/openclaw-settings/route.js";
import * as claude from "@/app/api/cli-tools/claude-settings/route.js";
import { CLIENT_KEY, CLIENT_NAME, CUSTOM_MODEL_ID_PREFIX } from "@/lib/cliToolBrand";
import { assertIsolatedHome, removeUnderHome } from "../helpers/isolatedHome.js";

const home = assertIsolatedHome();
const write = async (rel, content) => {
  const p = path.join(home, rel);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, content);
};
const tricky = "a,}b";

beforeEach(() =>
  removeUnderHome([".config", ".factory", ".openclaw", ".claude", ".claude.json"], home),
);

describe("CLI-tool status reads JSONC configs (YAN-3505)", () => {
  it("opencode", async () => {
    await write(
      ".config/opencode/opencode.json",
      `{\n  // mine\n  "note": "${tricky}",\n  "provider": { "${CLIENT_KEY}": { "models": {} } },\n}`,
    );
    const body = await (await opencode.GET()).json();
    expect(body.hasTokenhop).toBe(true);
    expect(body.config.note).toBe(tricky);
  });

  it("droid", async () => {
    await write(
      ".factory/settings.json",
      `{\n  // mine\n  "note": "${tricky}",\n  "customModels": [{ "id": "${CUSTOM_MODEL_ID_PREFIX}x" }],\n}`,
    );
    const body = await (await droid.GET()).json();
    expect(body.hasTokenhop).toBe(true);
    expect(body.settings.note).toBe(tricky);
  });

  it.skipIf(process.platform !== "linux")("copilot", async () => {
    await write(
      ".config/Code/User/chatLanguageModels.json",
      `[\n  // mine\n  { "name": "${CLIENT_NAME}", "note": "${tricky}", "models": [] },\n]`,
    );
    const body = await (await copilot.GET()).json();
    expect(body.hasTokenhop).toBe(true);
    expect(body.config[0].note).toBe(tricky);
  });

  it("openclaw", async () => {
    await write(
      ".openclaw/openclaw.json",
      `{\n  // mine\n  "note": "${tricky}",\n  "models": { "providers": { "${CLIENT_KEY}": {} } },\n}`,
    );
    const body = await (await openclaw.GET()).json();
    expect(body.hasTokenhop).toBe(true);
    expect(body.settings.note).toBe(tricky);
  });

  it("claude (settings.json and ~/.claude.json)", async () => {
    await write(
      ".claude/settings.json",
      `{\n  // mine\n  "note": "${tricky}",\n  "env": { "ANTHROPIC_BASE_URL": "http://localhost:20128" },\n}`,
    );
    await write(".claude.json", `{\n  // mine\n  "mcpServers": { "exa": {} },\n}`);
    const body = await (await claude.GET()).json();
    expect(body.hasTokenhop).toBe(true);
    expect(body.exaMcpEnabled).toBe(true);
    expect(body.settings.note).toBe(tricky);
  });

  // Commented configs now parse, so odd nested shapes reach the status code.
  it.each([
    ["droid", ".factory/settings.json", '// c\n{ "customModels": {} }', () => droid.GET()],
    [
      "droid null entry",
      ".factory/settings.json",
      '// c\n{ "customModels": [null] }',
      () => droid.GET(),
    ],
    [
      "openclaw",
      ".openclaw/openclaw.json",
      '// c\n{ "agents": { "list": {} } }',
      () => openclaw.GET(),
    ],
    [
      "openclaw null agent",
      ".openclaw/openclaw.json",
      '// c\n{ "agents": { "list": [null] } }',
      () => openclaw.GET(),
    ],
  ])("%s: a malformed nested shape reads as not configured", async (_name, rel, content, get) => {
    await write(rel, content);
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).hasTokenhop).toBe(false);
  });

  it.skipIf(process.platform !== "linux")(
    "copilot: a null entry reads as not configured",
    async () => {
      await write(".config/Code/User/chatLanguageModels.json", "// c\n[null]");
      const res = await copilot.GET();
      expect(res.status).toBe(200);
      expect((await res.json()).hasTokenhop).toBe(false);
    },
  );

  it("an unparseable config still reads as not configured", async () => {
    await write(".config/opencode/opencode.json", '{ "provider": { } "x" }');
    const res = await opencode.GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hasTokenhop).toBe(false);
    expect(body.config).toBeNull();
  });
});
