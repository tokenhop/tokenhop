// Process helpers for the launcher. Everything here targets processes by PID
// (PID file or exact listening port), never by substring-matching `ps` output,
// which used to SIGKILL unrelated Next.js apps, shells, and port clients.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { getDataDir } = require("../../../hooks/sqliteRuntime");

const { requireShared } = require("./requireShared");

const { ACTIVE, BRAND, LEGACY } = requireShared("brand");

const isPid = (pid) => Number.isInteger(pid) && pid > 0;

// Resolved per call so DATA_DIR changes (tests, env) are honoured.
function getPidFilePath() {
  return path.join(getDataDir(), ACTIVE.pidFile);
}

// legacy(9router): remove in v2
// An old launcher may still be running and recording itself here; null under the default brand.
function getLegacyPidFilePath() {
  const file = path.join(getDataDir(), LEGACY.pidFile);
  return file === getPidFilePath() ? null : file;
}

function readPidRecord(file) {
  try {
    const { launcher, server } = JSON.parse(fs.readFileSync(file, "utf8"));
    return { launcher: isPid(launcher) ? launcher : null, server: isPid(server) ? server : null };
  } catch {
    return null;
  }
}

// Valid records from the active file, then the legacy one, without duplicates.
function readPidFiles() {
  const records = [];
  for (const file of [getPidFilePath(), getLegacyPidFilePath()]) {
    const rec = file && readPidRecord(file);
    if (rec && !records.some((r) => r.launcher === rec.launcher && r.server === rec.server)) {
      records.push(rec);
    }
  }
  return records;
}

function readPidFile() {
  return readPidFiles()[0] ?? null;
}

function writePidFile({ launcher, server }) {
  const file = getPidFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ launcher, server }));
  // legacy(9router): remove in v2
  // Drop the legacy file once the launcher it recorded is gone.
  const legacyFile = getLegacyPidFilePath();
  const legacy = legacyFile && readPidRecord(legacyFile);
  if (legacy && !(legacy.launcher && isAlive(legacy.launcher))) {
    try {
      fs.unlinkSync(legacyFile);
    } catch {
      /* best effort */
    }
  }
}

// Only the launcher that wrote the file may remove it (a newer launcher may own it now).
function removePidFileIfOwner(pid) {
  if (readPidRecord(getPidFilePath())?.launcher !== pid) return false;
  try {
    fs.unlinkSync(getPidFilePath());
    return true;
  } catch {
    return false;
  }
}

function getCommandLine(pid) {
  if (!isPid(pid)) return null;
  try {
    if (process.platform === "linux") {
      return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim() || null;
    }
    const out =
      process.platform === "win32"
        ? execFileSync(
            "powershell",
            [
              "-NonInteractive",
              "-Command",
              `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
            ],
            { encoding: "utf8", windowsHide: true, timeout: 5000 },
          )
        : execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
            encoding: "utf8",
            timeout: 5000,
          });
    return out.trim() || null;
  } catch {
    return null;
  }
}

// A launcher is node running a script whose path ends in the package slug (npm bin
// shim) or `<slug>/cli.js`. A bare slug substring is not enough: shells, editors and
// test runners inside a checkout contain it too. Either slug matches, since an old
// launcher may still be running. legacy(9router): remove in v2
const LAUNCHER_SCRIPT = new RegExp(
  `[\\\\/](?:${BRAND.slug}|${LEGACY.slug})(?:[\\\\/]cli\\.js)?"?(?:\\s|$)`,
  "i",
);

function isLauncherCommandLine(cmd) {
  if (!cmd) return false;
  const runsNode = /^"?(?:[^"]*[\\/])?node(?:\.exe)?"?(?:\s|$)/i.test(cmd.trim());
  return runsNode && LAUNCHER_SCRIPT.test(cmd);
}

const NODE_OR_BUN_BIN = "(?:node|bun)(?:\\.exe)?";
const CLOUDFLARED_BIN = "cloudflared(?:\\.exe)?";
const TAILSCALE_BIN = "tailscaled?(?:\\.exe)?";
const MITM_SCRIPT = /(?:^|[\s"'\\/])mitm[\\/]server\.js["']*(?:\s|$)/i;
const NODE_OR_BUN_TOKEN = /(?:^|[\s"'\\/])(?:node|bun)(?:\.exe)?["']*(?:\s|$)/i;

// Matches an executable at the start of a command line (bare name or full path,
// unquoted or double-quoted). Spaces inside an unquoted absolute path are only
// allowed when not followed by another flag or path argument.
function hasLeadingBinary(cmd, binPattern) {
  if (!cmd) return false;
  const trimmed = String(cmd).trim();
  if (!trimmed) return false;
  const re = new RegExp(
    `^(?:"(?:[^"]*[\\\\/])?${binPattern}"|(?:(?:[A-Za-z]:[\\\\/]|\\/)(?:[^"\\s]|\\s(?![\\\\/-]|\\.\\.?[\\\\/]))*[\\\\/]|(?:[^\\s"]*[\\\\/]))?${binPattern})(?:\\s|$)`,
    "i",
  );
  return re.test(trimmed);
}

// Strips a leading `sudo` and its flag arguments (e.g. `-S -E`) so callers can
// inspect the wrapped executable.
function stripLeadingSudo(cmd) {
  if (!cmd) return "";
  const trimmed = String(cmd).trim();
  const m = trimmed.match(/^(?:"(?:[^"]*[\\/])?sudo"|(?:[^\s"]*[\\/])?sudo)\s+(.*)$/i);
  if (!m) return trimmed;
  return m[1].replace(/^(?:-[A-Za-z-]+\s+)+/, "");
}

function isMitmCommandLine(cmd) {
  if (!cmd || !MITM_SCRIPT.test(cmd)) return false;
  const trimmed = String(cmd).trim();
  const unwrapped = stripLeadingSudo(trimmed);
  if (hasLeadingBinary(unwrapped, NODE_OR_BUN_BIN)) return true;
  // Legacy sudo spawn runs `sudo -S -E sh -c "... '/path/to/node' '/path/to/mitm/server.js'"`.
  return (
    unwrapped !== trimmed &&
    hasLeadingBinary(unwrapped, "(?:sh|bash)") &&
    NODE_OR_BUN_TOKEN.test(unwrapped)
  );
}

function isCloudflaredCommandLine(cmd) {
  return hasLeadingBinary(cmd, CLOUDFLARED_BIN);
}

function isTailscaleCommandLine(cmd) {
  return hasLeadingBinary(stripLeadingSudo(cmd), TAILSCALE_BIN);
}

function getParentPid(pid) {
  if (!isPid(pid)) return null;
  try {
    let out;
    if (process.platform === "linux") {
      // /proc/<pid>/stat: "pid (comm) state ppid ..."; comm may contain spaces/parens.
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      out = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
    } else if (process.platform === "win32") {
      out = execFileSync(
        "powershell",
        [
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`,
        ],
        { encoding: "utf8", windowsHide: true, timeout: 5000 },
      );
    } else {
      out = execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 5000,
      });
    }
    const ppid = Number(String(out).trim());
    return isPid(ppid) ? ppid : null;
  } catch {
    return null;
  }
}

// `netstat -ano` rows: Proto  Local  Foreign  State  PID. Match the local port exactly
// (`findstr :80` also matched :8080) and only LISTENING rows (not connected clients).
function parseListeningPidsWindows(output, port) {
  const pids = new Set();
  for (const line of String(output).split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[0].toUpperCase() !== "TCP" || cols[3] !== "LISTENING") continue;
    const local = cols[1];
    const pid = Number(cols[4]);
    if (local.slice(local.lastIndexOf(":") + 1) === String(port) && isPid(pid)) pids.add(pid);
  }
  return [...pids];
}

function findListeningPids(port) {
  try {
    if (process.platform === "win32") {
      const out = execFileSync("netstat", ["-ano"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
      });
      return parseListeningPidsWindows(out, port);
    }
    // -sTCP:LISTEN: `lsof -ti:PORT` also returns clients connected to that port.
    const out = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    return [...new Set(out.split("\n").map(Number).filter(isPid))];
  } catch {
    return []; // lsof exits 1 when nothing listens
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForExit(pid, timeoutMs, { checkAlive = isAlive, sleep = sleepSync } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!checkAlive(pid)) return true;
    sleep(100);
  }
  return !checkAlive(pid);
}

function readPlainPidFile(pidFile) {
  try {
    const raw = fs.readFileSync(pidFile, "utf8").trim();
    if (!/^\d+$/.test(raw)) return null;
    const pid = Number(raw);
    return isPid(pid) ? pid : null;
  } catch {
    return null;
  }
}

// SIGTERM first (graceful) so the target can run its own cleanup, then SIGKILL.
function killPid(pid, { graceful = true } = {}) {
  if (!isPid(pid) || pid === process.pid) return;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/F", "/T", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      });
      return;
    }
    if (graceful) {
      process.kill(pid, "SIGTERM");
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline && isAlive(pid)) sleepSync(100);
      if (!isAlive(pid)) return;
    }
    process.kill(pid, "SIGKILL");
  } catch {
    /* already dead or not ours */
  }
}

// Kill a privileged process (MITM server): graceful SIGTERM first so it can
// clean up host entries before dying, then escalate to SIGKILL.
function killPrivilegedPid(pid, deps = {}) {
  if (!isPid(pid) || pid === (deps.selfPid ?? process.pid)) return;
  const platform = deps.platform ?? process.platform;
  const execFile = deps.execFileSync ?? execFileSync;
  const killProcess = deps.processKill ?? ((p, sig) => process.kill(p, sig));
  const wait = deps.waitForExit ?? waitForExit;

  if (platform === "win32") {
    try {
      execFile("taskkill", ["/T", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 2000,
      });
    } catch {
      /* best effort */
    }
    if (!wait(pid, 1500)) {
      try {
        execFile("taskkill", ["/F", "/T", "/PID", String(pid)], {
          stdio: "ignore",
          windowsHide: true,
          timeout: 3000,
        });
      } catch {
        /* best effort */
      }
    }
    if (!wait(pid, 500)) {
      try {
        execFile(
          "powershell",
          [
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            `Stop-Process -Id ${pid} -Force`,
          ],
          { stdio: "ignore", windowsHide: true, timeout: 3000 },
        );
      } catch {
        /* best effort */
      }
    }
    return;
  }

  try {
    execFile("sudo", ["-n", "kill", "-TERM", String(pid)], { stdio: "ignore", timeout: 2000 });
  } catch {
    try {
      killProcess(pid, "SIGTERM");
    } catch {
      /* already dead or not ours */
    }
  }
  if (!wait(pid, 1500)) {
    try {
      execFile("sudo", ["-n", "kill", "-9", String(pid)], { stdio: "ignore", timeout: 2000 });
    } catch {
      try {
        killProcess(pid, "SIGKILL");
      } catch {
        /* already dead or not ours */
      }
    }
  }
}

// Kill the PID recorded in a plain-text PID file only when it is still alive
// and its command line matches the expected process; always remove the file
// afterward so stale or reused PIDs are never left behind or signalled.
function killPidFileIfMatches(pidFile, matchCommandLine, opts = {}) {
  if (!pidFile || typeof matchCommandLine !== "function") return false;
  const checkAlive = opts.isAlive ?? isAlive;
  const readCmd = opts.getCommandLine ?? getCommandLine;
  const kill = opts.kill ?? ((p) => killPid(p, { graceful: false }));
  const selfPid = opts.selfPid ?? process.pid;

  try {
    if (!fs.existsSync(pidFile)) return false;
    const pid = readPlainPidFile(pidFile);
    let killed = false;
    if (isPid(pid) && pid !== selfPid && checkAlive(pid)) {
      const cmd = readCmd(pid);
      if (cmd && matchCommandLine(cmd)) {
        try {
          kill(pid);
          killed = true;
        } catch {
          /* best effort */
        }
      }
    }
    try {
      const current = readPlainPidFile(pidFile);
      if (current === null || current === pid) {
        fs.unlinkSync(pidFile);
      }
    } catch {
      /* best effort */
    }
    return killed;
  } catch {
    return false;
  }
}

module.exports = {
  getPidFilePath,
  readPidFile,
  readPidFiles,
  writePidFile,
  removePidFileIfOwner,
  getCommandLine,
  getParentPid,
  isLauncherCommandLine,
  isMitmCommandLine,
  isCloudflaredCommandLine,
  isTailscaleCommandLine,
  parseListeningPidsWindows,
  findListeningPids,
  isAlive,
  waitForExit,
  killPid,
  killPrivilegedPid,
  killPidFileIfMatches,
};
