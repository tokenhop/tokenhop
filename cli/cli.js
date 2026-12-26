#!/usr/bin/env node

const { spawn, exec } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const pkg = require("./package.json");
const { ensureSqliteRuntime, buildEnvWithRuntime, getDataDir } = require("./hooks/sqliteRuntime");
const {
  readPidFiles,
  writePidFile,
  removePidFileIfOwner,
  getCommandLine,
  getParentPid,
  isLauncherCommandLine,
  isMitmCommandLine,
  isCloudflaredCommandLine,
  isTailscaleCommandLine,
  findListeningPids,
  isAlive,
  killPid,
  killPrivilegedPid,
  killPidFileIfMatches,
} = require("./src/cli/utils/processControl");
const { ensureTrayRuntime } = require("./hooks/trayRuntime");
const { requireShared } = require("./src/cli/utils/requireShared");
const { parseLauncherArgs, DEFAULT_PORT, DEFAULT_HOST } = require("./src/cli/utils/args");

const { ACTIVE } = requireShared("brand");

// Configuration constants
const APP_NAME = pkg.name; // Use from package.json
// Always use Node.js runtime with absolute path
const RUNTIME = process.execPath;
const MAX_RESTARTS = 2;
const RESTART_RESET_MS = 30000; // Reset counter if alive > 30s

// First non-internal IPv4 — the address remote peers actually reach when bound to 0.0.0.0.
function getLanIp() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (i.family === "IPv4" && !i.internal) return i.address;
    }
  }
  return null;
}

function isWildcardHost(h) {
  return h === "0.0.0.0" || h === "::";
}

// Local URL stays "localhost"; warn separately when bound to all interfaces (network-exposed).
// IPv6 literals need brackets in URLs.
function getDisplayHost(host) {
  if (isWildcardHost(host)) return "localhost";
  return host.includes(":") ? `[${host}]` : host;
}

// Poll until the server accepts TCP connections on port, or timeout — avoids blind fixed waits.
function waitServerReady(port, host, { timeoutMs = 15000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  // Wildcard binds accept loopback; a specific bind only answers on its own address.
  const probeHost = isWildcardHost(host) ? "127.0.0.1" : host;
  return new Promise((resolve) => {
    const tryConnect = () => {
      const socket = net.connect({ host: probeHost, port }, () => {
        socket.destroy();
        resolve(true);
      });
      socket.on("error", () => {
        socket.destroy();
        if (Date.now() >= deadline) return resolve(false);
        setTimeout(tryConnect, intervalMs);
      });
    };
    tryConnect();
  });
}

// Get app data dir (honours DATA_DIR like src/lib/dataDir.js, where the server writes PID files)
function getAppDataDir() {
  return getDataDir();
}

// Kill PID from file only if it still belongs to the expected process (removes stale file otherwise)
function killByPidFile(pidFile, matchCommandLine) {
  killPidFileIfMatches(pidFile, matchCommandLine);
}

// Kill tunnel processes (cloudflared/tailscale) by their PID files
function killTunnelByPidFile() {
  const tunnelDir = path.join(getAppDataDir(), "tunnel");
  killByPidFile(path.join(tunnelDir, "cloudflared.pid"), isCloudflaredCommandLine);
  killByPidFile(path.join(tunnelDir, "tailscale.pid"), isTailscaleCommandLine);
}

// Kill MITM server by PID file (runs privileged, needs special handling)
// Verifies the PID still belongs to tokenhop's MITM server before signalling; deletes stale file otherwise.
function killProxyByPidFile() {
  killPidFileIfMatches(path.join(getAppDataDir(), "mitm", ".mitm.pid"), isMitmCommandLine, {
    kill: killPrivilegedPid,
  });
}

// Stop a previous launcher/server recorded in this install's PID file.
// Never matches by process name: `next-server` is every Next.js app's title and
// the package name appears in unrelated shells/test runners.
function killAllAppProcesses(serverPath) {
  // Background: MITM + tunnel/cloudflared run on separate ports/processes —
  // killing them doesn't free the app port, so don't block the critical path.
  // Server-side MITM manager has stale-lock recovery and starts deferred (~3s).
  setImmediate(() => {
    try {
      killProxyByPidFile();
    } catch {}
    try {
      killTunnelByPidFile();
    } catch {}
  });

  const records = readPidFiles();
  if (!records.length) return Promise.resolve();
  let killed = false;
  // Only trust a PID if it still runs our launcher/server (PIDs get reused).
  const cmdOf = (pid) =>
    pid && pid !== process.pid && isAlive(pid) ? getCommandLine(pid) || "" : "";
  for (const recorded of records) {
    const launcherCmd = cmdOf(recorded.launcher);
    // The recorded PID plus a launcher command line guards against PID reuse; a previous
    // launcher may have been started via another path (npx, global bin symlink, source).
    if (isLauncherCommandLine(launcherCmd)) {
      killPid(recorded.launcher); // SIGTERM lets it stop its own tray/MITM/tunnel/server
      killed = true;
    }
    const serverCmd = cmdOf(recorded.server);
    if (serverCmd.includes(serverPath) || serverCmd.includes("next-server")) {
      killPid(recorded.server, { graceful: false });
      killed = true;
    }
  }
  return new Promise((resolve) => setTimeout(resolve, killed ? 500 : 0));
}

// Kill whatever LISTENS on exactly this port (never clients connected to it).
// If the listener was spawned by another launcher (e.g. one without a PID
// file), stop that launcher first so it doesn't respawn the server into a crash loop.
function killProcessOnPort(port) {
  const pids = findListeningPids(port).filter((pid) => pid !== process.pid);
  for (const pid of pids) {
    const ppid = getParentPid(pid);
    const isOurServer = (getCommandLine(pid) || "").includes("next-server");
    if (
      isOurServer &&
      ppid &&
      ppid !== process.pid &&
      isLauncherCommandLine(getCommandLine(ppid))
    ) {
      killPid(ppid);
    }
    killPid(pid, { graceful: false });
  }
  // Wait for port to be released
  return new Promise((resolve) => setTimeout(resolve, pids.length ? 500 : 0));
}

// Open browser
function openBrowser(url) {
  const platform = process.platform;
  let cmd;

  if (platform === "darwin") {
    cmd = `open "${url}"`;
  } else if (platform === "win32") {
    cmd = `start "" "${url}"`;
  } else {
    cmd = `xdg-open "${url}"`;
  }

  exec(cmd, { windowsHide: true }, (err) => {
    if (err) {
      console.log(`Open browser manually: ${url}`);
    }
  });
}

function main() {
  const args = process.argv.slice(2);

  // Subcommands bypass the launcher flow: no runtime self-heal, no server spawn.
  // Most talk to an already-running gateway; `data migrate` must run before the
  // self-heal below writes into the legacy data dir.
  const subcommand = (() => {
    const [group, sub] = args;
    const cmd = (file) => require(`./src/cli/commands/${file}`);
    if (group === "xai" && sub === "video") return () => cmd("xaiVideo").run(args.slice(2));
    if (group === "auth" && sub === "setup-token") {
      return () => cmd("authSetupToken").run(args.slice(2));
    }
    if (group === "auth" && sub === "reset-mode") {
      return () => cmd("authResetMode").run(args.slice(2));
    }
    // `keys rotate` rotates the instance master key / a workspace key (owner only, YAN-365).
    if (group === "keys" && sub === "rotate") return () => cmd("keysRotate").run(args.slice(2));
    // YAN-377 lifecycle commands.
    if (group === "keys") return () => cmd("keys").run(args.slice(1));
    if (group === "users") return () => cmd("users").runUsers(args.slice(1));
    if (group === "workspaces") return () => cmd("users").runWorkspaces(args.slice(1));
    if (group === "grants") return () => cmd("grants").run(args.slice(1));
    if (group === "data") return () => cmd("dataMigrate").run(args.slice(1));
    return null;
  })();
  if (subcommand) {
    subcommand()
      .then((code) => process.exit(code))
      .catch((err) => {
        console.error(`❌ ${err?.message || err}`);
        process.exit(1);
      });
    return;
  }

  // Self-heal SQLite runtime deps (sql.js + better-sqlite3) into <data dir>/runtime
  // so the server can resolve them via NODE_PATH. Best-effort — sql.js is required,
  // better-sqlite3 is optional. Logs to stderr only on failure.
  try {
    ensureSqliteRuntime({ silent: true });
  } catch {}

  // Self-heal tray runtime (systray for macOS/Linux only). Windows skipped.
  try {
    ensureTrayRuntime({ silent: true });
  } catch {}

  // Parse arguments. Invalid or unknown options abort: silently falling back to the
  // defaults would bind 0.0.0.0 when the user asked for a local-only host.
  let parsed;
  try {
    parsed = parseLauncherArgs(args);
  } catch (err) {
    console.error(`❌ ${err.message}\nRun "${APP_NAME} --help" for usage.`);
    process.exit(2);
  }
  const { port, host, showLog, trayMode } = parsed;
  if (trayMode) process.env.TRAY_MODE = "1";

  if (parsed.help) {
    console.log(`
Usage: ${APP_NAME} [options]

Options:
  -p, --port <port>   Port to run the server (default: ${DEFAULT_PORT})
  -H, --host <host>   Host to bind (default: ${DEFAULT_HOST})
  -l, --log           Show server logs (default: hidden)
  -t, --tray          Run in system tray mode (background)
  -h, --help          Show this help message
  -v, --version       Show version

Commands:
  xai video --prompt "..." --output video.mp4
                      Generate a Grok Imagine video via the running gateway
                      (see: ${APP_NAME} xai video --help)
  auth setup-token [--port <port>]
                      Mint a one-time owner setup token for SSO owner linking
                      (see: ${APP_NAME} auth setup-token --help)
  grants list <connectionId> | grants revoke <connectionId> <grantId>
                      List or revoke a connection's grants (owner only)
                      (see: ${APP_NAME} grants --help)
  keys rotate [--workspace <id>] [--port <port>] [--yes]
                      Rotate the instance master key or one workspace key (owner only)
                      (see: ${APP_NAME} keys rotate --help)
  keys list | keys create <name> | keys revoke <id> | keys backup-hint
                      Manage gateway API keys (owner only)
                      (see: ${APP_NAME} keys --help)
  users list | approve | role | disable | enable | reset-password | transfer-owner
                      Manage users (owner only; needs users & teams on)
                      (see: ${APP_NAME} users --help)
  workspaces list | members | add-member | remove-member
                      Manage workspaces and members (owner only; needs users & teams on)
                      (see: ${APP_NAME} workspaces --help)
  auth reset-mode password [--port <port>]
                      Restore password login on the running server (owner only)
                      (see: ${APP_NAME} auth reset-mode --help)${
                        require("./src/cli/commands/dataMigrate").AVAILABLE
                          ? `
  data migrate [--dry-run]
                      Move the legacy data dir to the new one (stop the server first)`
                          : ""
                      }
`);
    process.exit(0);
  }
  if (parsed.version) {
    console.log(pkg.version);
    process.exit(0);
  }

  // Find standalone server (bundled in bin/app for published package).
  // Prefer custom-server.js (injects real socket IP) when present.
  const standaloneDir = path.join(__dirname, "app");
  const customServerPath = path.join(standaloneDir, "custom-server.js");
  const serverPath = fs.existsSync(customServerPath)
    ? customServerPath
    : path.join(standaloneDir, "server.js");

  if (!fs.existsSync(serverPath)) {
    console.error("Error: Standalone build not found.");
    console.error("Please run 'npm run build:cli' first.");
    process.exit(1);
  }

  // Show interface selection menu
  async function showInterfaceMenu() {
    const { selectMenu } = require("./src/cli/utils/input");
    const { clearScreen } = require("./src/cli/utils/display");
    const { getEndpoint } = require("./src/cli/utils/endpoint");

    clearScreen();

    const displayHost = getDisplayHost(host);

    // Detect tunnel/local mode for server URL display
    let serverUrl;
    try {
      const { endpoint, tunnelEnabled } = await getEndpoint(port);
      serverUrl = tunnelEnabled ? endpoint.replace(/\/v1$/, "") : `http://${displayHost}:${port}`;
    } catch {
      serverUrl = `http://${displayHost}:${port}`;
    }

    const subtitle = `🚀 Server: \x1b[32m${serverUrl}\x1b[0m`;

    const menuItems = [
      { label: "Web UI (Open in Browser)", icon: "🌐" },
      { label: "Terminal UI (Interactive CLI)", icon: "💻" },
      { label: "Hide to Tray (Background)", icon: "🔔" },
      { label: "Exit", icon: "🚪" },
    ];

    const selected = await selectMenu(`Choose Interface (v${pkg.version})`, menuItems, 0, subtitle);

    if (selected === 0) return "web";
    if (selected === 1) return "terminal";
    if (selected === 2) return "hide";
    return "exit";
  }

  function startServer() {
    const displayHost = getDisplayHost(host);
    const url = `http://${displayHost}:${port}/dashboard`;
    // Surface real network exposure when bound to all interfaces (default 0.0.0.0).
    if (isWildcardHost(host)) {
      const lanIp = getLanIp();
      if (lanIp) {
        console.log(
          `\x1b[33m⚠ Network-exposed: reachable at http://${lanIp}:${port} (bound ${host}). Use --host 127.0.0.1 for local-only.\x1b[0m`,
        );
      }
    }

    let restartCount = 0;
    let serverStartTime = Date.now();
    // Set after repeated crashes; sticky so later respawns keep MITM off.
    let mitmDisabled = false;

    const CRASH_LOG_LINES = 50;
    let crashLog = [];

    function spawnServer() {
      serverStartTime = Date.now();
      crashLog = [];
      const child = spawn(
        RUNTIME,
        ["--dns-result-order=ipv4first", "--max-old-space-size=6144", serverPath],
        {
          cwd: standaloneDir,
          stdio: showLog ? "inherit" : ["ignore", "ignore", "pipe"],
          detached: true,
          windowsHide: true,
          env: {
            ...buildEnvWithRuntime(process.env),
            PORT: port.toString(),
            HOSTNAME: host,
            // The server persists mitmEnabled=false itself (it owns the SQLite DB).
            ...(mitmDisabled ? { TOKENHOP_DISABLE_MITM: "1" } : {}),
          },
        },
      );
      // Lets the next launch / dashboard shutdown target exactly these processes.
      if (child.pid) {
        try {
          writePidFile({ launcher: process.pid, server: child.pid });
        } catch {}
      }
      if (!showLog && child.stderr) {
        child.stderr.on("data", (data) => {
          const lines = data.toString().split("\n").filter(Boolean);
          crashLog.push(...lines);
          if (crashLog.length > CRASH_LOG_LINES) crashLog = crashLog.slice(-CRASH_LOG_LINES);
        });
      }
      return child;
    }

    let server = spawnServer();

    // Cleanup function - force kill server process
    let isCleaningUp = false;
    function cleanup() {
      if (isCleaningUp) return;
      isCleaningUp = true;
      try {
        removePidFileIfOwner(process.pid);
      } catch {}
      try {
        // Kill tray if running
        try {
          const { killTray } = require("./src/cli/tray/tray");
          killTray();
        } catch {}
        // Kill MITM server (privileged process) via PID file
        killProxyByPidFile();
        // Kill cloudflared/tailscale via PID file (only this app's tunnel)
        killTunnelByPidFile();
        // Kill server process (and its POSIX process group)
        if (server.pid) {
          killPid(server.pid, { graceful: false });
          if (process.platform !== "win32") {
            try {
              process.kill(-server.pid, "SIGKILL");
            } catch {}
          }
        }
      } catch {}
    }

    // Suppress all errors during shutdown (systray lib throws JSON parse errors)
    let isShuttingDown = false;
    process.on("uncaughtException", (err) => {
      if (isShuttingDown) return;
      console.error("Error:", err.message);
    });

    // Every exit path: stop the children, then exit once they have been signalled.
    function shutdown(message) {
      isShuttingDown = true;
      if (message) console.log(message);
      cleanup();
      setTimeout(() => process.exit(0), 100);
    }
    const onSignal = (message) => () => {
      if (!isShuttingDown) shutdown(message);
    };
    process.on("SIGINT", onSignal("\nExiting..."));
    process.on("SIGTERM", onSignal());
    process.on("SIGHUP", onSignal());

    // Initialize tray icon (runs alongside TUI)
    const initTrayIcon = () => {
      try {
        const { initTray } = require("./src/cli/tray/tray");
        initTray({
          port,
          host,
          onQuit: () => shutdown("\n👋 Shutting down from tray..."),
          onOpenDashboard: () => openBrowser(url),
        });
      } catch {
        // Tray not available - continue without it
      }
    };

    // Before the mode branches: tray and headless return early but still need crash restarts.
    attachServerEvents();

    // Tray-only mode: no TUI, just tray icon
    if (trayMode) {
      // Ignore SIGHUP so macOS terminal close doesn't kill the background tray process
      process.removeAllListeners("SIGHUP");
      process.on("SIGHUP", () => {});

      console.log(`\n🚀 ${pkg.name} v${pkg.version}`);
      console.log(`Server: http://${displayHost}:${port}`);

      waitServerReady(port, host).then(() => {
        initTrayIcon();
        console.log("\n💡 Router is now running in system tray. Close this terminal if you want.");
        console.log("   Right-click tray icon to open dashboard or quit.\n");
      });

      return;
    }

    // Headless (pm2, systemd, docker without -t): no TTY for the menu, so keep
    // serving until a signal arrives instead of treating the missing menu as "Exit".
    if (!process.stdin.isTTY) {
      console.log(`\n🚀 ${pkg.name} v${pkg.version}`);
      console.log("No TTY detected: running headless. Stop with SIGINT/SIGTERM.");
      waitServerReady(port, host).then((ready) => {
        if (ready) console.log(`Server: http://${displayHost}:${port}`);
      });
      return;
    }

    // Wait for server to be ready, then show interface menu loop + tray
    waitServerReady(port, host).then(async () => {
      // Start tray icon alongside TUI
      initTrayIcon();

      try {
        while (true) {
          const choice = await showInterfaceMenu();

          if (choice === "web") {
            openBrowser(url);
            // Wait for user to come back
            const { pause } = require("./src/cli/utils/input");
            await pause("\nPress Enter to go back to menu...");
          } else if (choice === "terminal") {
            // Start Terminal UI - it will return when user selects Back
            const { startTerminalUI } = require("./src/cli/terminalUI");
            await startTerminalUI(port);
            // Loop continues, show menu again
          } else if (choice === "hide") {
            const { clearScreen } = require("./src/cli/utils/display");
            clearScreen();

            // Autostart stays opt-in via the tray menu ("Enable Auto-start").
            if (process.platform === "darwin") {
              // macOS: keep current process alive — spawning a detached child puts
              // it outside the login session so NSStatusItem silently fails.
              process.removeAllListeners("SIGHUP");
              process.on("SIGHUP", () => {});

              console.log("\n⏳ Switching to tray mode... (icon already visible in menu bar)");
              console.log(`🔔 ${ACTIVE.name} is running in tray (PID: ${process.pid})`);
              console.log(`   Server: http://${displayHost}:${port}`);
              console.log("\n💡 You can close this terminal. Right-click tray icon to quit.\n");

              // Tray already init'd at startup — just keep event loop alive.
              return;
            }

            // Windows/Linux: spawn detached bgProcess (systray works fine in child)
            console.log("\n⏳ Starting background process... (tray icon will appear in ~3s)");

            const bgProcess = spawn(
              process.execPath,
              [
                "--dns-result-order=ipv4first",
                __filename,
                "--tray",
                "-p",
                port.toString(),
                "-H",
                host,
              ],
              {
                detached: true,
                stdio: "ignore",
                windowsHide: true,
                env: { ...process.env },
              },
            );
            bgProcess.unref();

            console.log(`🔔 ${ACTIVE.name} is now running in background (PID: ${bgProcess.pid})`);
            console.log(`   Server: http://${displayHost}:${port}`);
            console.log("\n💡 You can close this terminal. Right-click tray icon to quit.\n");

            // cleanup() kills server so bgProcess can claim the port fresh
            isShuttingDown = true;
            cleanup();
            process.exit(0);
          } else if (choice === "exit") {
            shutdown("\nExiting...");
            return;
          }
        }
      } catch (err) {
        console.error("Error:", err.message);
        isShuttingDown = true;
        cleanup();
        process.exit(1);
      }
    });

    function attachServerEvents() {
      server.on("error", (err) => {
        console.error("Failed to start server:", err.message);
        if (!isShuttingDown) {
          tryRestart();
        } else {
          cleanup();
          process.exit(1);
        }
      });

      server.on("close", (code) => {
        if (isShuttingDown || code === 0) {
          try {
            removePidFileIfOwner(process.pid);
          } catch {}
          process.exit(code || 0);
          return;
        }
        tryRestart(code);
      });
    }

    function tryRestart(code) {
      const aliveMs = Date.now() - serverStartTime;
      // Reset counter if last run was stable
      if (aliveMs >= RESTART_RESET_MS) restartCount = 0;

      const printCrashLog = () => {
        if (!crashLog.length) return;
        console.error("\n--- Server crash log ---");
        for (const line of crashLog) {
          console.error(line);
        }
        console.error("--- End crash log ---\n");
      };

      if (restartCount >= MAX_RESTARTS) {
        printCrashLog();
        if (mitmDisabled) {
          console.error("\n❌ Server keeps crashing with MITM disabled. Giving up.");
          isShuttingDown = true;
          cleanup();
          process.exit(1);
        }
        console.error(
          `\n⚠️  Server crashed ${MAX_RESTARTS} times. Disabling MITM and restarting...`,
        );
        mitmDisabled = true;
        restartCount = 0;
        server = spawnServer();
        attachServerEvents();
        return;
      }

      restartCount++;
      const delay = Math.min(1000 * restartCount, 10000);
      console.error(
        `\n⚠️  Server exited (code=${code ?? "unknown"}). Restarting in ${delay / 1000}s... (${restartCount}/${MAX_RESTARTS})`,
      );
      printCrashLog();

      setTimeout(() => {
        server = spawnServer();
        attachServerEvents();
      }, delay);
    }
  }

  killAllAppProcesses(serverPath)
    .then(() => killProcessOnPort(port))
    .then(() => startServer());
}

main();
