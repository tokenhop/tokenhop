const { exec } = require("child_process");
const fs = require("fs");
const path = require("path");
const { requireShared } = require("../utils/requireShared");

const { ACTIVE } = requireShared("brand");

let trayInstance = null;

/**
 * Icon file for this platform and the active brand. macOS gets the mono
 * template glyph when the brand ships one (see isTemplateIcon below).
 */
function trayIconFile() {
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";
  if (isMac && ACTIVE.trayIconTemplate) {
    return `${ACTIVE.trayIconName}-template.png`;
  }
  return `${ACTIVE.trayIconName}${isWin ? ".ico" : ".png"}`;
}

/**
 * Get icon base64 from file — used for systray (mac/linux)
 */
function getIconBase64() {
  try {
    const iconPath = path.join(__dirname, trayIconFile());
    if (fs.existsSync(iconPath)) {
      return fs.readFileSync(iconPath).toString("base64");
    }
  } catch (e) {}
  // Fallback: minimal green dot icon (PNG)
  return "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABGdBTUEAALGPC/xhBQAAAAlwSFlzAAALEwAACxMBAJqcGAAAAHpJREFUOE9jYBgFgwEwMjIy/Gdg+P8fyP4PxP8ZGBgEcBnGyMjIsICBgSEAhyH/gfgBUNN8XJoZsdkCVL8Ah+b/QPwbqvkBMvk/AwMDAzYX/GdgYAhAN+A/SICRWAMYGfFEJSMjzriEiwDR/xmIa2RkZCSqnZERb3QCAAo3KxzxbKe1AAAAAElFTkSuQmCC";
}

/**
 * Check if system tray is supported on current OS
 * Supported: macOS, Windows, Linux (with GUI)
 */
function isTraySupported() {
  const platform = process.platform;
  if (!["darwin", "win32", "linux"].includes(platform)) {
    return false;
  }
  if (platform === "linux" && !process.env.DISPLAY) {
    return false;
  }
  return true;
}

/**
 * Initialize system tray with menu
 * @param {Object} options - { port, host, onQuit, onOpenDashboard }
 * @returns {Object|null} tray instance or null if not supported/failed
 */
function initTray(options) {
  if (!isTraySupported()) {
    return null;
  }

  // Windows uses PowerShell NotifyIcon (AV-safe), others use systray
  if (process.platform === "win32") {
    return initWindowsTray(options);
  }
  return initUnixTray(options);
}

/**
 * Build menu items array shared between platforms
 */
function buildMenuItems(port, autostartEnabled) {
  return [
    { title: `${ACTIVE.name} (Port ${port})`, tooltip: "Server is running", enabled: false },
    { title: "Open Dashboard", tooltip: "Open in browser", enabled: true },
    {
      title: autostartEnabled ? "✓ Auto-start Enabled" : "Enable Auto-start",
      tooltip: "Run on OS startup",
      enabled: true,
    },
    { title: "Quit", tooltip: "Stop server and exit", enabled: true },
  ];
}

// Menu item indexes
const MENU_INDEX = { STATUS: 0, DASHBOARD: 1, AUTOSTART: 2, QUIT: 3 };

/**
 * Get current autostart state
 */
function getAutostartEnabled() {
  try {
    const { isAutoStartEnabled } = require("./autostart");
    return isAutoStartEnabled();
  } catch (e) {
    return false;
  }
}

/**
 * Handle menu item click (shared logic)
 */
function handleClick(index, options, onAutostartToggle) {
  const { onQuit, onOpenDashboard, port, host } = options;
  if (index === MENU_INDEX.DASHBOARD) {
    if (onOpenDashboard) onOpenDashboard();
    else openBrowser(`http://localhost:${port}/dashboard`);
  } else if (index === MENU_INDEX.AUTOSTART) {
    const enabled = getAutostartEnabled();
    try {
      const { enableAutoStart, disableAutoStart } = require("./autostart");
      if (enabled) disableAutoStart();
      // Keep the boot instance on the same host/port (e.g. local-only 127.0.0.1).
      else enableAutoStart(undefined, { port, host });
      onAutostartToggle(!enabled);
    } catch (e) {}
  } else if (index === MENU_INDEX.QUIT) {
    console.log("\n👋 Shutting down...");
    if (onQuit) onQuit();
    killTray();
    setTimeout(() => process.exit(0), 500);
  }
}

/**
 * Windows tray via PowerShell NotifyIcon
 */
function initWindowsTray(options) {
  const { port } = options;
  try {
    const { initWinTray } = require("./trayWin");
    const iconPath = path.join(__dirname, `${ACTIVE.trayIconName}.ico`);
    const autostartEnabled = getAutostartEnabled();
    const items = buildMenuItems(port, autostartEnabled);

    trayInstance = initWinTray({
      iconPath,
      tooltip: `${ACTIVE.name} - Port ${port}`,
      items,
      onClick: (index) => {
        handleClick(index, options, (newEnabled) => {
          const newTitle = newEnabled ? "✓ Auto-start Enabled" : "Enable Auto-start";
          trayInstance.updateItem(MENU_INDEX.AUTOSTART, newTitle, true);
        });
      },
    });

    return trayInstance;
  } catch (err) {
    return null;
  }
}

/**
 * macOS/Linux tray via the `systray2` binary (ensureTrayRuntime installs it in
 * the runtime dir and evicts the legacy `systray` package, whose binary modern
 * macOS rejects).
 */
function resolveSystray() {
  try {
    const { getRuntimeNodeModules } = require("../../../hooks/sqliteRuntime");
    return require(path.join(getRuntimeNodeModules(), "systray2")).default;
  } catch (e) {}
  // systray2 resolvable from the package's own node_modules / NODE_PATH
  try {
    return require("systray2").default;
  } catch (e) {}
  return null;
}

function chmodTrayBin() {
  // systray2's npm tarball occasionally lands without +x on the bundled Go
  // binary (observed on macOS). spawn() then fails with EACCES. Best-effort
  // chmod on every init avoids a hard-to-diagnose silent tray failure.
  try {
    const { getRuntimeNodeModules } = require("../../../hooks/sqliteRuntime");
    const binName = process.platform === "darwin" ? "tray_darwin_release" : "tray_linux_release";
    const candidates = [
      path.join(getRuntimeNodeModules(), "systray2", "traybin", binName),
      path.join(__dirname, "..", "..", "..", "node_modules", "systray2", "traybin", binName),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
    }
  } catch (e) {}
}

function initUnixTray(options) {
  const { port } = options;
  try {
    const SysTray = resolveSystray();
    if (!SysTray) return null;

    chmodTrayBin();

    const autostartEnabled = getAutostartEnabled();
    const items = buildMenuItems(port, autostartEnabled);

    const menu = {
      icon: getIconBase64(),
      // macOS gets the mono template glyph when the active brand ships one
      // (alpha-only silhouette, macOS tints it for the menu bar). Otherwise
      // the icon is a full-color RGBA logo and must not be a template icon:
      // macOS would render it as a solid white square, since template mode
      // only uses the alpha channel.
      isTemplateIcon: process.platform === "darwin" && ACTIVE.trayIconTemplate === true,
      title: "",
      tooltip: `${ACTIVE.name} - Port ${port}`,
      items,
    };

    trayInstance = new SysTray({ menu, debug: false, copyDir: true });

    trayInstance.onClick((action) => {
      handleClick(action.seq_id, options, (newEnabled) => {
        trayInstance.sendAction({
          type: "update-item",
          item: {
            title: newEnabled ? "✓ Auto-start Enabled" : "Enable Auto-start",
            tooltip: "Run on OS startup",
            enabled: true,
          },
          seq_id: MENU_INDEX.AUTOSTART,
        });
      });
    });

    // ready() rejects when the binary fails (crash, EACCES, …): say why the icon
    // didn't appear instead of leaving a misleading "running in tray" log.
    trayInstance.ready().catch((err) => {
      process.stderr.write(
        `[${ACTIVE.slug}] tray failed to start: ${err && err.message ? err.message : err}\n`,
      );
    });

    return trayInstance;
  } catch (err) {
    process.stderr.write(`[${ACTIVE.slug}] tray init error: ${err.message}\n`);
    return null;
  }
}

/**
 * Remove the tray icon. Callers exit the process right after, so this does not
 * wait: systray2's kill(false) sends {type:"exit"} so the Go binary calls
 * systray.Quit() and releases its NSStatusItem (SIGKILL leaves a ghost macOS
 * menubar icon), without exiting node itself. The Windows tray's kill() sends
 * the PowerShell script its own kill command.
 */
function killTray() {
  const instance = trayInstance;
  trayInstance = null;
  if (!instance) return;
  try {
    Promise.resolve(instance.kill(false)).catch(() => {});
  } catch (e) {}
}

/**
 * Open browser
 */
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

  exec(cmd);
}

module.exports = {
  initTray,
  killTray,
  trayIconFile,
};
