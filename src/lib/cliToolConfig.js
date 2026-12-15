import { exec } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { parseJSONC, parseTOML } from "confbox";
import { ACTIVE } from "@/shared/brand";

const execAsync = promisify(exec);

// True when `binary` is on PATH or any of `paths` (its config, an off-PATH
// install) exists. On Windows %APPDATA%\npm joins PATH so npm global packages
// are found. `binary` goes to a shell: pass a literal, never user input.
export async function isToolInstalled(binary, ...paths) {
  try {
    const isWindows = os.platform() === "win32";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(`${isWindows ? "where" : "which"} ${binary}`, { windowsHide: true, env });
    return true;
  } catch {
    for (const candidate of paths) {
      try {
        await fs.access(candidate);
        return true;
      } catch {
        /* try next */
      }
    }
    return false;
  }
}

// Thrown when a user's CLI-tool config file exists but can't be parsed. Write
// paths must surface this instead of falling back to `{}` — writing `{}` back
// wipes the user's own settings (MCP servers, providers, trust entries, …).
export class ConfigParseError extends Error {
  constructor(filePath, cause) {
    super(
      `Could not parse ${filePath}: ${cause?.message || cause}. Fix or remove the file, then retry — ${ACTIVE.name} will not overwrite it.`,
    );
    this.name = "ConfigParseError";
    this.filePath = filePath;
  }
}

// Raw config text. null when missing; any other read error throws.
export const readTextConfig = async (filePath) => {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

const readConfigFile = async (filePath, parse) => {
  const content = await readTextConfig(filePath);
  if (!content?.trim()) return null;
  try {
    return parse(content);
  } catch (error) {
    throw new ConfigParseError(filePath, error);
  }
};

// JSON config (comments and trailing commas tolerated). null when missing/empty;
// throws ConfigParseError when present but unparseable or not the expected
// top-level shape ("object" by default, or "array").
export const readJsonConfig = (filePath, expected = "object") =>
  readConfigFile(filePath, (content) => {
    const value = parseJSONC(content, { allowTrailingComma: true });
    if (value === null) return null;
    const isArray = Array.isArray(value);
    if (expected === "array" ? !isArray : isArray || typeof value !== "object") {
      throw new Error(`expected a JSON ${expected}`);
    }
    return value;
  });

// Read-only status variant of readJsonConfig: an unreadable config reads as null
// ("not configured") instead of throwing, so a GET never 500s and the UI does
// not mistake a broken file for "tool not installed". Same JSONC parser as Apply.
export const readJsonConfigForStatus = async (filePath, expected = "object") => {
  try {
    return await readJsonConfig(filePath, expected);
  } catch {
    return null;
  }
};

// TOML config. Same contract as readJsonConfig.
export const readTomlConfig = (filePath) => readConfigFile(filePath, parseTOML);

// Read-only status variant of readTomlConfig, same contract as readJsonConfigForStatus.
export const readTomlConfigForStatus = async (filePath) => {
  try {
    return await readTomlConfig(filePath);
  } catch {
    return null;
  }
};

// 422 response for a ConfigParseError, else null (caller keeps its own 500 path).
export const configErrorResponse = (error) =>
  error instanceof ConfigParseError
    ? NextResponse.json({ error: error.message }, { status: 422 })
    : null;
