// YAN-351: the users & teams switch. CI runs the suite with TOKENHOP_MULTI_USER
// both off and on, so every case here pins the env it needs.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));

const ENV = "TOKENHOP_MULTI_USER";
const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
let saved;

beforeEach(async () => {
  saved = process.env[ENV];
  delete process.env[ENV];
  vi.resetModules();
  // DATA_DIR is per file: reset the stored switch so cases don't depend on order.
  const { updateSettings } = await import("@/lib/db/index.js");
  await updateSettings({ multiUserEnabled: false });
});

afterEach(() => {
  if (saved === undefined) delete process.env[ENV];
  else process.env[ENV] = saved;
  vi.resetModules();
});

const load = () => import("@/lib/users/featureSwitch.js");
// Tracked + untracked files matching; git grep exits 1 when nothing matches.
const gitGrep = (args) => {
  try {
    return execFileSync("git", ["grep", "--untracked", "-l", ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean)
      .sort();
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
};
const store = async (value) => {
  const { updateSettings } = await import("@/lib/db/index.js");
  await updateSettings({ multiUserEnabled: value });
};

describe("isMultiUserEnabled precedence", () => {
  it("defaults to off on a fresh install", async () => {
    const { isMultiUserEnabled } = await load();
    expect(await isMultiUserEnabled()).toBe(false);
  });

  it("falls back to the stored setting when the env is unset or empty", async () => {
    await store(true);
    expect(await (await load()).isMultiUserEnabled()).toBe(true);
    vi.resetModules();
    process.env[ENV] = "";
    expect(await (await load()).isMultiUserEnabled()).toBe(true);
  });

  it("env on/off wins over the stored setting", async () => {
    await store(true);
    process.env[ENV] = "off";
    expect(await (await load()).isMultiUserEnabled()).toBe(false);
    await store(false);
    vi.resetModules();
    process.env[ENV] = "on";
    expect(await (await load()).isMultiUserEnabled()).toBe(true);
  });

  it.each(["true", "1", "ON", "yes", " on"])("fails fast on invalid env %j", async (value) => {
    process.env[ENV] = value;
    await expect(load()).rejects.toThrow(/TOKENHOP_MULTI_USER: invalid value/);
  });
});

describe("requireMultiUser", () => {
  it("answers 404 while off and passes through while on", async () => {
    process.env[ENV] = "off";
    const off = await (await load()).requireMultiUser();
    expect(off.status).toBe(404);
    vi.resetModules();
    process.env[ENV] = "on";
    expect(await (await load()).requireMultiUser()).toBeNull();
  });

  it("hides every guarded route while off", async () => {
    // Add each multi-user route here as it lands: a route missing the guard fails.
    const GUARDED_ROUTES = [
      "src/app/api/workspaces/route.js",
      "src/app/api/users/[id]/logout-all/route.js",
      "src/app/api/auth/sso/preview/route.js",
      "src/app/api/audit/route.js",
      "src/app/api/auth/logout-all/route.js",
      "src/app/api/auth/reset-mode/route.js",
      "src/app/api/auth/setup-token/route.js",
      "src/app/api/grants/route.js",
      "src/app/api/me/identities/[id]/route.js",
      "src/app/api/me/identities/route.js",
      "src/app/api/me/sessions/[id]/route.js",
      "src/app/api/me/sessions/route.js",
      "src/app/api/me/preferences/route.js",
      "src/app/api/me/reauth/route.js",
      "src/app/api/me/workspace/route.js",
      "src/app/api/invitations/accept/route.js",
      "src/app/api/providers/[id]/grants/[grantId]/route.js",
      "src/app/api/providers/[id]/grants/route.js",
      "src/app/api/settings/keys/rotate/route.js",
      "src/app/api/users/[id]/password/route.js",
      "src/app/api/users/[id]/route.js",
      "src/app/api/users/ownership-transfer/route.js",
      "src/app/api/users/ownership-transfer/sso/route.js",
      "src/app/api/users/route.js",
      "src/app/api/workspaces/[id]/invitations/[inviteId]/route.js",
      "src/app/api/workspaces/[id]/invitations/route.js",
      "src/app/api/workspaces/[id]/keys/rotate/route.js",
      "src/app/api/workspaces/[id]/settings/route.js",
    ];
    const found = gitGrep(["requireMultiUser", "--", "src/app/**/route.js"]);
    expect(found).toEqual([...GUARDED_ROUTES].sort());
    process.env[ENV] = "off";
    for (const file of found) {
      const mod = await import(path.join(REPO_ROOT, file));
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        if (typeof mod[method] !== "function") continue;
        const req = new Request("http://localhost/x", { method });
        const res = await mod[method](req, { params: Promise.resolve({}) });
        expect(res.status, `${method} ${file}`).toBe(404);
      }
    }
  });
});

describe("multiUserEnabled setting", () => {
  it("is off in the defaults, raw value hidden from GET and unauthorized PATCH rejected", async () => {
    const { DEFAULT_SETTINGS } = await import("@/lib/db/repos/settingsRepo.js");
    expect(DEFAULT_SETTINGS.multiUserEnabled).toBe(false);
    await (await import("@/lib/db/index.js")).updateSettings({ requireLogin: true });
    const { PATCH } = await import("@/app/api/settings/route.js");
    const res = await PATCH(
      new Request("http://localhost/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ multiUserEnabled: true }),
      }),
    );
    expect([401, 403]).toContain(res.status);
    expect(await (await load()).isMultiUserEnabled()).toBe(false);
    const { GET } = await import("@/app/api/settings/route.js");
    expect(await (await GET()).json()).not.toHaveProperty("multiUserEnabled");
  });

  it("is not restored from a database backup", async () => {
    const { exportDb } = await import("@/lib/db/index.js");
    const { getCliToken } = await import("@/lib/auth/cliToken");
    const backup = await exportDb();
    backup.settings = { ...backup.settings, multiUserEnabled: true };
    const { POST } = await import("@/app/api/settings/database/route.js");
    const res = await POST(
      new Request("http://localhost/api/settings/database", {
        method: "POST",
        headers: { "x-9r-cli-token": await getCliToken() },
        body: JSON.stringify(backup),
      }),
    );
    expect(res.status).toBe(200);
    expect(await (await load()).isMultiUserEnabled()).toBe(false);
  });

  it("has a single reader: only featureSwitch.js names the env var or the setting", () => {
    const hits = gitGrep([
      "-E",
      "TOKENHOP_MULTI_USER|MULTI_USER\\b|multiUserEnabled",
      "--",
      "src",
      "open-sse",
      "cli",
    ]);
    // Only the switch module may consume the raw reader, even among files
    // allowed to declare the control, submit its PATCH or deny config imports.
    expect(gitGrep(["getMultiUserEnabledSettingRaw", "--", "src", "open-sse", "cli"])).toEqual([
      "src/lib/db/repos/settingsRepo.js",
      "src/lib/users/featureSwitch.js",
    ]);
    expect(hits).toEqual([
      // CLI strings document required server mode; they never read the switch.
      "cli/README.md",
      "cli/src/cli/commands/_runApi.js",
      "cli/src/cli/commands/grants.js",
      "cli/src/cli/commands/keys.js",
      "cli/src/cli/commands/users.js",
      // UI declares/submits the control; only featureSwitch reads the raw store.
      "src/app/(dashboard)/dashboard/settings/registryCore.js",
      "src/app/(dashboard)/dashboard/settings/sections/UsersTeamsSetting.js",
      "src/app/api/settings/database/route.js",
      "src/app/api/settings/multiUserSwitchPatch.js",
      "src/app/api/settings/route.js",
      "src/app/api/settings/validateSectionSettings.js",
      // Restore bookkeeping preserves the live value, never resolves mode.
      "src/lib/db/helpers/gatewayKeyTransfer.js",
      // YAN-1547: the dedicated control's atomic write + off-period adoption.
      "src/lib/db/repos/ownership.js",
      "src/lib/db/repos/settingsRepo.js",
      "src/lib/settingsConfigDoc.js",
      "src/lib/users/featureSwitch.js",
    ]);
  });
});
