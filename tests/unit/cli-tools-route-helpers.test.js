// Helpers every CLI-tool settings route shares (YAN-3494).
// HOME is a per-file temp dir (tests/setup), so nothing touches the real home.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const execCalls = vi.hoisted(() => []);
const onPath = vi.hoisted(() => new Set());
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal();
  const exec = (command, options, done) => {
    execCalls.push({ command, options });
    done(onPath.has(command) ? null : new Error("not found"), "", "");
  };
  return { ...actual, exec, default: { ...actual, exec } };
});
const storage = vi.hoisted(() => ({ read: () => ({ storage: "legacy" }) }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => ({}) }));
vi.mock("@/lib/db/apiKeyState.js", () => ({ readApiKeyStorageState: () => storage.read() }));

import {
  ConfigParseError,
  isToolInstalled,
  readTextConfig,
  readTomlConfig,
  readTomlConfigForStatus,
} from "@/lib/cliToolConfig";
import { withHashedMode } from "@/lib/cliToolConfigs/credentialBoundary";
import { assertIsolatedHome } from "../helpers/isolatedHome.js";

let dir;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(assertIsolatedHome(), "helpers-"));
  execCalls.length = 0;
  onPath.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("isToolInstalled", () => {
  it("is true when the binary is on PATH, without looking at the paths", async () => {
    vi.spyOn(os, "platform").mockReturnValue("linux");
    onPath.add("which tool");
    expect(await isToolInstalled("tool", path.join(dir, "missing"))).toBe(true);
    expect(execCalls[0].options.env).toBe(process.env);
  });

  it("falls back to any existing path, else false", async () => {
    const config = path.join(dir, "config.toml");
    const missing = path.join(dir, "missing");
    expect(await isToolInstalled("tool", missing, config)).toBe(false);
    await fs.writeFile(config, "");
    expect(await isToolInstalled("tool", missing, config)).toBe(true);
  });

  it("uses `where` with the npm global dir on PATH on Windows", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    vi.stubEnv("APPDATA", "C:\\Roaming");
    onPath.add("where tool");
    expect(await isToolInstalled("tool")).toBe(true);
    expect(execCalls[0].options.env.PATH).toBe(`C:\\Roaming\\npm;${process.env.PATH}`);
  });
});

describe("config readers", () => {
  it("readTextConfig: null when missing, text otherwise, throws on other errors", async () => {
    const file = path.join(dir, "a.txt");
    expect(await readTextConfig(file)).toBeNull();
    await fs.writeFile(file, "");
    expect(await readTextConfig(file)).toBe("");
    await expect(readTextConfig(dir)).rejects.toThrow();
  });

  it("readTomlConfigForStatus reads a broken file as null where Apply throws", async () => {
    const file = path.join(dir, "a.toml");
    await fs.writeFile(file, "a = [");
    await expect(readTomlConfig(file)).rejects.toBeInstanceOf(ConfigParseError);
    expect(await readTomlConfigForStatus(file)).toBeNull();
    await fs.writeFile(file, "a = 1");
    expect(await readTomlConfigForStatus(file)).toEqual({ a: 1 });
  });
});

describe("withHashedMode", () => {
  it.each([
    ["hashed", true],
    ["legacy", false],
  ])("passes %s storage to the handler", async (mode, hashed) => {
    storage.read = () => ({ storage: mode });
    const handler = vi.fn(async () => "response");
    expect(await withHashedMode(handler)("request")).toBe("response");
    expect(handler).toHaveBeenCalledWith(hashed, "request");
  });

  it("answers 503 without running the handler when key storage is unreadable", async () => {
    storage.read = () => {
      throw new Error("bad marker");
    };
    const handler = vi.fn();
    const res = await withHashedMode(handler)("request");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Key storage unavailable" });
    expect(handler).not.toHaveBeenCalled();
  });
});
