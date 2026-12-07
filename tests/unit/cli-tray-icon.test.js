// YAN-334: the tray picks its icon per brand and platform — macOS gets the
// mono template glyph for tokenhop, Windows the .ico, others the .png.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const TRAY = require.resolve("../../cli/src/cli/tray/tray.js");
const BRAND_CJS = require.resolve("../../src/shared/brand/index.cjs");
const PACKED_BRAND = new URL("../../cli/src/shared/brand/index.cjs", import.meta.url);
const { BRAND_IDS } = require(BRAND_CJS);

const ORIGINAL_PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");

function clearTrayCache() {
  delete require.cache[TRAY];
  delete require.cache[BRAND_CJS];
  // requireShared prefers this copy when the CLI package has been built.
  if (existsSync(PACKED_BRAND)) {
    delete require.cache[require.resolve("../../cli/src/shared/brand/index.cjs")];
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  Object.defineProperty(process, "platform", ORIGINAL_PLATFORM);
  clearTrayCache();
});

it.each(BRAND_IDS)("resolves the tray icon per platform (%s)", (brandId) => {
  vi.stubEnv("NEXT_PUBLIC_BRAND", brandId);
  clearTrayCache();
  const { trayIconFile } = require(TRAY);

  const isTokenhop = brandId === BRAND_IDS[1];
  const name = isTokenhop ? "icon-tokenhop" : "icon";
  const expectFile = {
    darwin: `${name}${isTokenhop ? "-template" : ""}.png`,
    win32: `${name}.ico`,
    linux: `${name}.png`,
  };
  for (const platform of ["darwin", "win32", "linux"]) {
    Object.defineProperty(process, "platform", { ...ORIGINAL_PLATFORM, value: platform });
    expect(trayIconFile(), `${brandId} on ${platform}`).toBe(expectFile[platform]);
  }
});
