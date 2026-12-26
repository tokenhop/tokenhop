import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

const require = createRequire(import.meta.url);
const PC = require.resolve("../../cli/src/cli/utils/processControl.js");
const BRAND_CJS = require.resolve("../../src/shared/brand/index.cjs");
// processControl prefers the copy the CLI build packs into cli/src/shared/ when it exists.
const PACKED_BRAND_CJS = path.join(path.dirname(PC), "..", "..", "shared", "brand", "index.cjs");
const pc = require(PC);
const { ACTIVE, BRAND, LEGACY } = require(BRAND_CJS);

describe("parseListeningPidsWindows", () => {
  it("matches only LISTENING rows on the exact local port", () => {
    const netstat = [
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       111",
      "  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       222",
      "  TCP    [::]:80                [::]:0                 LISTENING       111",
      "  TCP    127.0.0.1:80           127.0.0.1:50000        ESTABLISHED     333",
      "  TCP    127.0.0.1:50000        127.0.0.1:80           ESTABLISHED     444",
      "  UDP    0.0.0.0:80             *:*                                    555",
    ].join("\r\n");
    expect(pc.parseListeningPidsWindows(netstat, 80)).toEqual([111]);
    expect(pc.parseListeningPidsWindows(netstat, 8080)).toEqual([222]);
    expect(pc.parseListeningPidsWindows(netstat, 8)).toEqual([]);
  });
});

describe("isLauncherCommandLine", () => {
  it("accepts node running a launcher script of either brand only", () => {
    for (const cmd of [
      "node /usr/local/bin/9router", // legacy(9router): an old launcher may still run
      "/usr/bin/node --dns-result-order=ipv4first /home/u/.npm/lib/node_modules/9router/cli.js --tray -p 20128", // legacy(9router): an old launcher may still run
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\9router\\cli.js"', // legacy(9router): an old launcher may still run
      `node /usr/local/bin/${BRAND.slug}`,
      `/usr/bin/node /home/u/.npm/lib/node_modules/${BRAND.slug}/cli.js --tray`,
      `"C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\node_modules\\${BRAND.slug}\\cli.js"`,
    ]) {
      expect(pc.isLauncherCommandLine(cmd)).toBe(true);
    }
    for (const cmd of [
      "bash -lc cd /home/u/src/9router && python -m http.server 20128", // legacy(9router): an old launcher may still run
      "/bin/zsh -c cd /home/u/9router && npx vitest run", // legacy(9router): an old launcher may still run
      "node /home/u/9router/node_modules/vitest/vitest.mjs run", // legacy(9router): an old launcher may still run
      `node /home/u/${BRAND.slug}/node_modules/vitest/vitest.mjs run`,
      "next-server (v16.3.6)",
      "",
      null,
    ]) {
      expect(pc.isLauncherCommandLine(cmd)).toBe(false);
    }
  });
});

describe("launcher PID file", () => {
  it("round-trips under DATA_DIR and is only removed by its owner", () => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "9r-pid-"));
    expect(pc.getPidFilePath()).toBe(path.join(process.env.DATA_DIR, ACTIVE.pidFile));
    expect(pc.readPidFile()).toBeNull();

    pc.writePidFile({ launcher: 100, server: 200 });
    expect(pc.readPidFile()).toEqual({ launcher: 100, server: 200 });
    expect(pc.removePidFileIfOwner(999)).toBe(false);
    expect(pc.removePidFileIfOwner(100)).toBe(true);
    expect(fs.existsSync(pc.getPidFilePath())).toBe(false);

    fs.writeFileSync(pc.getPidFilePath(), "not json");
    expect(pc.readPidFile()).toBeNull();
  });
});

// legacy(9router): remove in v2 — an old launcher may still record itself in the legacy file.
describe("launcher PID file under the tokenhop brand", () => {
  const savedBrand = process.env.NEXT_PUBLIC_BRAND;
  const DEAD_PID = 2147483646;
  let th;
  let dir;

  function reload(brand) {
    if (brand === undefined) delete process.env.NEXT_PUBLIC_BRAND;
    else process.env.NEXT_PUBLIC_BRAND = brand;
    for (const f of [BRAND_CJS, PACKED_BRAND_CJS, PC]) {
      if (fs.existsSync(f)) delete require.cache[f];
    }
    return require(PC);
  }

  beforeEach(() => {
    th = reload("tokenhop");
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-pid-"));
    process.env.DATA_DIR = dir;
  });
  afterEach(() => reload(savedBrand));

  const legacyFile = () => path.join(dir, LEGACY.pidFile);
  const writeLegacy = (rec) => fs.writeFileSync(legacyFile(), JSON.stringify(rec));

  it("writes the new file and reads a legacy-only file", () => {
    expect(th.getPidFilePath()).toBe(path.join(dir, BRAND.pidFile));
    writeLegacy({ launcher: 100, server: 200 });
    expect(th.readPidFile()).toEqual({ launcher: 100, server: 200 });
  });

  it("returns both records when both files exist, new first", () => {
    fs.writeFileSync(th.getPidFilePath(), JSON.stringify({ launcher: 300, server: 400 }));
    writeLegacy({ launcher: 100, server: 200 });
    expect(th.readPidFiles()).toEqual([
      { launcher: 300, server: 400 },
      { launcher: 100, server: 200 },
    ]);
  });

  it("removes the legacy file only once its launcher is gone", () => {
    writeLegacy({ launcher: process.pid, server: null });
    th.writePidFile({ launcher: 300, server: 400 });
    expect(fs.existsSync(legacyFile())).toBe(true);

    writeLegacy({ launcher: DEAD_PID, server: null });
    th.writePidFile({ launcher: 300, server: 400 });
    expect(fs.existsSync(legacyFile())).toBe(false);
    expect(th.readPidFiles()).toEqual([{ launcher: 300, server: 400 }]);
  });
});

describe("MITM and tunnel command-line matchers", () => {
  it("isMitmCommandLine matches only node/bun (direct or sudo) running mitm/server.js", () => {
    for (const cmd of [
      "node /home/u/.tokenhop/runtime/mitm/server.js",
      "/usr/local/bin/node --max-old-space-size=4096 /home/u/.tokenhop/runtime/mitm/server.js",
      "/usr/bin/node /app/src/mitm/server.js",
      "/opt/homebrew/bin/bun /Users/u/.tokenhop/runtime/mitm/server.js",
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\u\\.tokenhop\\runtime\\mitm\\server.js"',
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Jane Doe\\.tokenhop\\runtime\\mitm\\server.js"',
      'node "/Users/Jane Doe/.tokenhop/runtime/mitm/server.js"',
      "sudo -S -E /usr/bin/node /home/u/.tokenhop/runtime/mitm/server.js",
      "/usr/bin/sudo -S -E /opt/homebrew/bin/node /Users/u/.tokenhop/runtime/mitm/server.js",
      "sudo -S -E sh -c HOME='/Users/u' ROUTER_API_KEY='k' MITM_ROUTER_BASE='http://localhost:20128' NODE_ENV=production '/usr/local/bin/node' '/Users/u/.tokenhop/runtime/mitm/server.js'",
      "sudo -S -E sh -c \"HOME='/Users/O'\\''Brien' NODE_ENV=production '/usr/local/bin/node' '/Users/u/.tokenhop/runtime/mitm/server.js'\"",
    ]) {
      expect(pc.isMitmCommandLine(cmd), cmd).toBe(true);
    }

    // Linux /proc/<pid>/cmdline preserves NUL argv boundaries for paths containing spaces.
    expect(
      pc.isMitmCommandLine(
        pc.formatLinuxCmdline("/usr/bin/node\0/home/My Documents/mitm/server.js\0"),
      ),
    ).toBe(true);
    expect(
      pc.isMitmCommandLine(
        pc.formatLinuxCmdline("/usr/bin/node\0/home/My\0Documents/mitm/server.js\0"),
      ),
    ).toBe(false);

    expect(
      pc.isMitmCommandLine("/usr/bin/node /opt/proxy/server.js", {
        configuredPath: "/opt/proxy/server.js",
      }),
    ).toBe(true);
    expect(
      pc.isMitmCommandLine('/usr/bin/node "/opt/my proxy/server.js"', {
        configuredPath: "/opt/my proxy/server.js",
      }),
    ).toBe(true);
    expect(
      pc.isMitmCommandLine("/usr/bin/node /opt/my proxy/server.js", {
        configuredPath: "/opt/my proxy/server.js",
      }),
    ).toBe(false);
    expect(
      pc.isMitmCommandLine("/usr/bin/node /opt/worker.js /opt/proxy/server.js", {
        configuredPath: "/opt/proxy/server.js",
      }),
    ).toBe(false);

    // Ambiguous unquoted paths with spaces fail closed even if DATA_DIR contains spaces.
    const savedDataDir = process.env.DATA_DIR;
    try {
      process.env.DATA_DIR = "/home/My Documents";
      expect(pc.isMitmCommandLine("node /home/My Documents/mitm/server.js")).toBe(false);
      expect(
        pc.isMitmCommandLine(
          "sudo -S -E sh -c \"HOME='/u' /usr/bin/node /home/My Documents/mitm/server.js\"",
        ),
      ).toBe(false);
    } finally {
      if (savedDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = savedDataDir;
    }

    for (const cmd of [
      "vim /home/u/.tokenhop/runtime/mitm/server.js",
      "/usr/bin/vim /home/u/.tokenhop/runtime/mitm/server.js",
      "/usr/bin/vim src/mitm/server.js",
      "/usr/bin/vim bin/node src/mitm/server.js",
      "/home/editor bin/node src/mitm/server.js",
      "bash -lc 'cat /home/u/.tokenhop/runtime/mitm/server.js'",
      "sh -c 'node /home/u/.tokenhop/runtime/mitm/server.js'",
      "sudo cat /home/u/.tokenhop/runtime/mitm/server.js",
      "sudo -S -E sh -c 'cat /home/u/.tokenhop/runtime/mitm/server.js'",
      "sudo -S -E sh -c \"HOME='/Users/u' '/usr/local/bin/node' '/opt/worker.js' '/Users/u/.tokenhop/runtime/mitm/server.js'\"",
      "sudo -S -E sh -c \"HOME='/Users/u' /usr/local/bin/node /home/u/worker /app/src/mitm/server.js\"",
      "sudo -S -E sh -c \"HOME='/Users/u' /usr/local/bin/node - /app/src/mitm/server.js\"",
      "node /opt/worker.js /app/src/mitm/server.js",
      "node /home/u/worker /app/src/mitm/server.js",
      "node - /app/src/mitm/server.js",
      "node /home/My Documents/mitm/server.js",
      "node -e \"console.log('/app/src/mitm/server.js')\"",
      "node --eval=1 /app/src/mitm/server.js",
      "node --print=1 /app/src/mitm/server.js",
      "node -r /app/src/mitm/server.js /opt/worker.js",
      "node /home/u/other-app/server.js",
      "node /home/u/mymitm/server.js",
      "node /home/u/mitm/server.js.bak",
      "node /home/u/tokenhop/src/mitm/manager.js",
      "node /home/u/tokenhop/node_modules/vitest/vitest.mjs run tests/unit/mitm-root-ca.test.js",
      "next-server (v16.3.6)",
      "",
      null,
      undefined,
    ]) {
      expect(pc.isMitmCommandLine(cmd), String(cmd)).toBe(false);
    }
  });

  it("isCloudflaredCommandLine matches only cloudflared executables", () => {
    for (const cmd of [
      "cloudflared tunnel --url http://127.0.0.1:20128",
      "/home/u/.tokenhop/bin/cloudflared tunnel --url http://127.0.0.1:20128 --config /tmp/c/config.yml",
      '"/Users/Jane Doe/.tokenhop/bin/cloudflared" tunnel --url http://127.0.0.1:20128',
      '"C:\\Users\\u\\.tokenhop\\bin\\cloudflared.exe" tunnel --url http://127.0.0.1:20128',
      '"C:\\Users\\Jane Doe\\.tokenhop\\bin\\cloudflared.exe" tunnel --url http://127.0.0.1:20128',
    ]) {
      expect(pc.isCloudflaredCommandLine(cmd), cmd).toBe(true);
    }

    // Linux /proc/<pid>/cmdline NUL boundaries distinguish space-containing paths from args.
    expect(
      pc.isCloudflaredCommandLine(
        pc.formatLinuxCmdline(
          "/home/Jane Doe/.tokenhop/bin/cloudflared\0tunnel\0--url\0http://127.0.0.1:20128\0",
        ),
      ),
    ).toBe(true);
    expect(
      pc.isCloudflaredCommandLine(pc.formatLinuxCmdline("/home/editor\0bin/tools/cloudflared\0")),
    ).toBe(false);

    // Ambiguous unquoted paths with spaces fail closed even when DATA_DIR contains spaces.
    const savedDataDir = process.env.DATA_DIR;
    try {
      process.env.DATA_DIR = "/home/editor bin";
      expect(pc.isCloudflaredCommandLine("/home/editor bin/tools/cloudflared")).toBe(false);
    } finally {
      if (savedDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = savedDataDir;
    }

    for (const cmd of [
      "vim /home/u/.tokenhop/tunnel/cloudflared.pid",
      "/usr/bin/vim /home/u/.tokenhop/bin/cloudflared",
      "/usr/bin/vim bin/cloudflared",
      "/home/editor bin/tools/cloudflared",
      "/Users/Jane Doe/vim bin/cloudflared",
      "C:\\tools\\vim.exe bin\\cloudflared.exe",
      "C:\\tools\\vim bin\\cloudflared.exe",
      "/usr/bin/cat ./bin/cloudflared",
      "bash -lc 'pkill cloudflared'",
      "node /home/u/tokenhop/node_modules/vitest/vitest.mjs run tests/unit/tunnel-pid-ownership.test.js",
      "/usr/local/bin/mycloudflared tunnel",
      "python3 -m http.server 20128",
      "",
      null,
      undefined,
    ]) {
      expect(pc.isCloudflaredCommandLine(cmd), String(cmd)).toBe(false);
    }
  });

  it("isTailscaleCommandLine matches only tailscale/tailscaled executables (direct or sudo)", () => {
    for (const cmd of [
      "tailscale funnel 20128",
      "tailscaled --socket=/home/u/.tokenhop/tailscale/tailscaled.sock --statedir=/home/u/.tokenhop/tailscale",
      "/usr/local/bin/tailscaled --socket=/Users/u/.tokenhop/tailscale/tailscaled.sock",
      "sudo -S /usr/local/bin/tailscaled --socket=/Users/u/.tokenhop/tailscale/tailscaled.sock",
      "/usr/bin/sudo -S tailscaled --socket=/home/u/.tokenhop/tailscale/tailscaled.sock",
      '"C:\\Program Files\\Tailscale\\tailscale.exe" funnel 20128',
    ]) {
      expect(pc.isTailscaleCommandLine(cmd), cmd).toBe(true);
    }

    for (const cmd of [
      "vim /home/u/.tokenhop/tunnel/tailscale.pid",
      "/usr/bin/vim /usr/local/bin/tailscaled",
      "/usr/bin/vim bin/tailscaled",
      "/home/editor bin/tools/tailscaled",
      "/usr/bin/vim bin/sudo tailscaled",
      "sudo cat /home/u/.tokenhop/tunnel/tailscale.pid",
      "bash -lc 'tailscale status'",
      "node /home/u/tailscale/index.js",
      "/usr/local/bin/mytailscaled --socket=/tmp/s",
      "python3 -m http.server 20128",
      "",
      null,
      undefined,
    ]) {
      expect(pc.isTailscaleCommandLine(cmd), String(cmd)).toBe(false);
    }
  });
});

describe("killPidFileIfMatches", () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "th-pidfile-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("kills and removes the PID file when PID is alive and command line matches", () => {
    const pidFile = path.join(tmpDir, "cloudflared.pid");
    fs.writeFileSync(pidFile, "424242\n");
    const kill = vi.fn();

    const killed = pc.killPidFileIfMatches(pidFile, pc.isCloudflaredCommandLine, {
      isAlive: () => true,
      getCommandLine: () => "/home/u/.tokenhop/bin/cloudflared tunnel --url http://127.0.0.1:20128",
      kill,
      selfPid: 999999,
    });

    expect(killed).toBe(true);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(424242, expect.any(Object));
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it("does not kill and deletes the stale PID file when PID was reused by another process", () => {
    const pidFile = path.join(tmpDir, ".mitm.pid");
    fs.writeFileSync(pidFile, "424242");
    const kill = vi.fn();

    const killed = pc.killPidFileIfMatches(pidFile, pc.isMitmCommandLine, {
      isAlive: () => true,
      getCommandLine: () => "/usr/sbin/sshd -D",
      kill,
      selfPid: 999999,
    });

    expect(killed).toBe(false);
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it("does not probe cmdline or kill when the recorded PID is already dead, and deletes the file", () => {
    const pidFile = path.join(tmpDir, "tailscale.pid");
    fs.writeFileSync(pidFile, "424242");
    const getCommandLine = vi.fn();
    const kill = vi.fn();

    const killed = pc.killPidFileIfMatches(pidFile, pc.isTailscaleCommandLine, {
      isAlive: () => false,
      getCommandLine,
      kill,
      selfPid: 999999,
    });

    expect(killed).toBe(false);
    expect(getCommandLine).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it("does not kill and retains the PID file when command line cannot be read for a live process", () => {
    const pidFile = path.join(tmpDir, ".mitm.pid");
    fs.writeFileSync(pidFile, "424242");
    const kill = vi.fn();

    const killed = pc.killPidFileIfMatches(pidFile, pc.isMitmCommandLine, {
      isAlive: () => true,
      getCommandLine: () => null,
      kill,
      selfPid: 999999,
    });

    expect(killed).toBe(false);
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(true);
  });

  it("deletes the PID file if the process dies before command line lookup returns", () => {
    const pidFile = path.join(tmpDir, ".mitm.pid");
    fs.writeFileSync(pidFile, "424242");
    let checks = 0;
    const kill = vi.fn();

    const killed = pc.killPidFileIfMatches(pidFile, pc.isMitmCommandLine, {
      isAlive: () => ++checks === 1,
      getCommandLine: () => null,
      kill,
      selfPid: 999999,
    });

    expect(killed).toBe(false);
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it("retains the PID file when a verified kill returns false (process still alive)", () => {
    const pidFile = path.join(tmpDir, ".mitm.pid");
    fs.writeFileSync(pidFile, "424242");
    const kill = vi.fn(() => false);

    const killed = pc.killPidFileIfMatches(pidFile, pc.isMitmCommandLine, {
      isAlive: () => true,
      getCommandLine: () => "node /home/u/.tokenhop/runtime/mitm/server.js",
      kill,
      selfPid: 999999,
    });

    expect(killed).toBe(false);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(pidFile)).toBe(true);
  });

  it("never kills selfPid and removes the stale PID file", () => {
    const pidFile = path.join(tmpDir, "cloudflared.pid");
    fs.writeFileSync(pidFile, "55555");
    const isAlive = vi.fn(() => true);
    const getCommandLine = vi.fn(() => "cloudflared tunnel");
    const kill = vi.fn();

    const killed = pc.killPidFileIfMatches(pidFile, pc.isCloudflaredCommandLine, {
      isAlive,
      getCommandLine,
      kill,
      selfPid: 55555,
    });

    expect(killed).toBe(false);
    expect(isAlive).not.toHaveBeenCalled();
    expect(getCommandLine).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it("deletes corrupt or non-positive PID files without killing anything", () => {
    for (const bad of ["", "abc", "-5", "0", "123abc"]) {
      const pidFile = path.join(tmpDir, `bad-${bad || "empty"}.pid`);
      fs.writeFileSync(pidFile, bad);
      const kill = vi.fn();

      const killed = pc.killPidFileIfMatches(pidFile, () => true, {
        isAlive: () => true,
        getCommandLine: () => "cloudflared tunnel",
        kill,
        selfPid: 999999,
      });

      expect(killed).toBe(false);
      expect(kill).not.toHaveBeenCalled();
      expect(fs.existsSync(pidFile)).toBe(false);
    }
  });

  it("is a no-op when the PID file does not exist", () => {
    const kill = vi.fn();
    expect(
      pc.killPidFileIfMatches(path.join(tmpDir, "missing.pid"), pc.isMitmCommandLine, { kill }),
    ).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it("retains the PID file if the kill callback throws while the process is still alive", () => {
    const pidFile = path.join(tmpDir, "cloudflared.pid");
    fs.writeFileSync(pidFile, "424242");

    const killed = pc.killPidFileIfMatches(pidFile, pc.isCloudflaredCommandLine, {
      isAlive: () => true,
      getCommandLine: () => "cloudflared tunnel",
      kill: () => {
        throw new Error("boom");
      },
      selfPid: 999999,
    });

    expect(killed).toBe(false);
    expect(fs.existsSync(pidFile)).toBe(true);
  });

  it("does not remove the PID file if a successor process replaced it during kill", () => {
    const pidFile = path.join(tmpDir, ".mitm.pid");
    fs.writeFileSync(pidFile, "424242");

    const killed = pc.killPidFileIfMatches(pidFile, pc.isMitmCommandLine, {
      isAlive: () => true,
      getCommandLine: () => "node /home/u/.tokenhop/runtime/mitm/server.js",
      kill: () => {
        fs.writeFileSync(pidFile, "535353");
      },
      selfPid: 999999,
    });

    expect(killed).toBe(true);
    expect(fs.readFileSync(pidFile, "utf8")).toBe("535353");
  });
});

describe("waitForExit", () => {
  it("returns true once checkAlive becomes false without waiting past exit", () => {
    let checks = 0;
    const sleep = vi.fn();
    const exited = pc.waitForExit(424242, 500, {
      checkAlive: () => ++checks < 2,
      sleep,
    });

    expect(exited).toBe(true);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("returns false when the process stays alive past the timeout", () => {
    const sleep = vi.fn();
    const exited = pc.waitForExit(424242, 0, {
      checkAlive: () => true,
      sleep,
    });

    expect(exited).toBe(false);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("killPrivilegedPid", () => {
  it("stops after sudo SIGTERM on unix when the process exits promptly", () => {
    const execFileSync = vi.fn();
    const processKill = vi.fn();
    const waitForExit = vi.fn(() => true);

    const exited = pc.killPrivilegedPid(424242, {
      platform: "linux",
      execFileSync,
      processKill,
      waitForExit,
      selfPid: 999999,
    });

    expect(exited).toBe(true);
    expect(execFileSync).toHaveBeenCalledTimes(1);
    expect(execFileSync).toHaveBeenCalledWith(
      "sudo",
      ["-n", "kill", "-TERM", "424242"],
      expect.objectContaining({ stdio: "ignore" }),
    );
    expect(processKill).not.toHaveBeenCalled();
  });

  it("escalates to SIGKILL on unix when the process stays alive, falling back to direct signals if sudo fails", () => {
    const execFileSync = vi.fn(() => {
      throw new Error("sudo password required");
    });
    const processKill = vi.fn();
    const waitForExit = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);

    const exited = pc.killPrivilegedPid(424242, {
      platform: "darwin",
      execFileSync,
      processKill,
      waitForExit,
      matchCommandLine: pc.isMitmCommandLine,
      getCommandLine: () => "node /home/u/.tokenhop/runtime/mitm/server.js",
      selfPid: 999999,
    });

    expect(exited).toBe(true);
    expect(execFileSync).toHaveBeenNthCalledWith(
      1,
      "sudo",
      ["-n", "kill", "-TERM", "424242"],
      expect.any(Object),
    );
    expect(execFileSync).toHaveBeenNthCalledWith(
      2,
      "sudo",
      ["-n", "kill", "-9", "424242"],
      expect.any(Object),
    );
    expect(processKill).toHaveBeenNthCalledWith(1, 424242, "SIGTERM");
    expect(processKill).toHaveBeenNthCalledWith(2, 424242, "SIGKILL");
  });

  it("skips SIGKILL escalation when the PID is reused by another process during the grace wait", () => {
    const execFileSync = vi.fn();
    const processKill = vi.fn();
    const waitForExit = vi.fn(() => false);

    const exited = pc.killPrivilegedPid(424242, {
      platform: "linux",
      execFileSync,
      processKill,
      waitForExit,
      matchCommandLine: pc.isMitmCommandLine,
      getCommandLine: () => "/usr/sbin/sshd -D",
      selfPid: 999999,
    });

    expect(exited).toBe(true);
    expect(execFileSync).toHaveBeenCalledTimes(1);
    expect(execFileSync).toHaveBeenCalledWith(
      "sudo",
      ["-n", "kill", "-TERM", "424242"],
      expect.any(Object),
    );
    expect(processKill).not.toHaveBeenCalled();
  });

  it("returns false when the process stays alive after all escalation attempts", () => {
    const execFileSync = vi.fn(() => {
      throw new Error("sudo password required");
    });
    const processKill = vi.fn(() => {
      throw new Error("EPERM");
    });
    const waitForExit = vi.fn(() => false);

    const exited = pc.killPrivilegedPid(424242, {
      platform: "linux",
      execFileSync,
      processKill,
      waitForExit,
      matchCommandLine: pc.isMitmCommandLine,
      getCommandLine: () => "sudo -S -E /usr/bin/node /home/u/.tokenhop/runtime/mitm/server.js",
      selfPid: 999999,
    });

    expect(exited).toBe(false);
  });

  it("escalates taskkill -> force taskkill -> PowerShell Stop-Process on Windows", () => {
    const execFileSync = vi.fn();
    const waitForExit = vi
      .fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);

    const exited = pc.killPrivilegedPid(424242, {
      platform: "win32",
      execFileSync,
      processKill: vi.fn(),
      waitForExit,
      matchCommandLine: pc.isMitmCommandLine,
      getCommandLine: () =>
        '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\u\\.tokenhop\\runtime\\mitm\\server.js"',
      selfPid: 999999,
    });

    expect(exited).toBe(true);
    expect(execFileSync).toHaveBeenNthCalledWith(
      1,
      "taskkill",
      ["/T", "/PID", "424242"],
      expect.any(Object),
    );
    expect(execFileSync).toHaveBeenNthCalledWith(
      2,
      "taskkill",
      ["/F", "/T", "/PID", "424242"],
      expect.any(Object),
    );
    expect(execFileSync).toHaveBeenNthCalledWith(
      3,
      "powershell",
      expect.arrayContaining(["Stop-Process -Id 424242 -Force"]),
      expect.any(Object),
    );
  });

  it("refuses invalid PIDs and selfPid", () => {
    const execFileSync = vi.fn();
    const processKill = vi.fn();

    for (const bad of [0, -1, Number.NaN, 55555]) {
      expect(
        pc.killPrivilegedPid(bad, {
          platform: "linux",
          execFileSync,
          processKill,
          waitForExit: () => true,
          selfPid: 55555,
        }),
      ).toBe(false);
    }

    expect(execFileSync).not.toHaveBeenCalled();
    expect(processKill).not.toHaveBeenCalled();
  });
});

describe("cli/cli.js PID file kill wiring", () => {
  it("guards MITM and tunnel PID files via killPidFileIfMatches and binary matchers", () => {
    const cliSource = fs.readFileSync(require.resolve("../../cli/cli.js"), "utf8");
    expect(cliSource).toContain("killPidFileIfMatches(pidFile, matchCommandLine)");
    expect(cliSource).toContain(
      'path.join(tunnelDir, "cloudflared.pid"), isCloudflaredCommandLine',
    );
    expect(cliSource).toContain('path.join(tunnelDir, "tailscale.pid"), isTailscaleCommandLine');
    expect(cliSource).toContain(
      'killPidFileIfMatches(path.join(getAppDataDir(), "mitm", ".mitm.pid"), isMitmCommandLine, {',
    );
    expect(cliSource).toContain("kill: killPrivilegedPid");
    expect(cliSource).not.toContain("sudo -n kill");
  });
});
