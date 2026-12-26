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

function formatLinuxCmdline(raw) {
  const parts = String(raw)
    .split("\0")
    .filter((part) => part.length > 0)
    .map((part) => (/\s/.test(part) ? `"${part}"` : part));
  return parts.join(" ").trim() || null;
}

function getCommandLine(pid) {
  if (!isPid(pid)) return null;
  try {
    if (process.platform === "linux") {
      return formatLinuxCmdline(fs.readFileSync(`/proc/${pid}/cmdline`, "utf8"));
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

const NODE_VALUE_FLAGS = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "-C",
  "--conditions",
  "--env-file",
  "--env-file-if-exists",
  "--diagnostic-dir",
  "--redirect-warnings",
  "--title",
  "--max-http-header-size",
  "--heapsnapshot-signal",
  "--openssl-config",
  "--cpu-prof-dir",
  "--heap-prof-dir",
  "--input-type",
]);

const NODE_EVAL_FLAGS = new Set(["-e", "--eval", "-p", "--print"]);

function matchesBinaryName(exePath, binPattern) {
  if (!exePath) return false;
  const base = exePath.slice(Math.max(exePath.lastIndexOf("/"), exePath.lastIndexOf("\\")) + 1);
  return new RegExp(`^${binPattern}$`, "i").test(base);
}

// Extract the leading executable and remaining argument string from a command line.
// Identifies argv[0] separately from arguments so relative args like
// `/usr/bin/vim bin/cloudflared` are never consumed as part of the executable path,
// while still supporting quoted paths and unquoted paths with spaces in standard
// user/Windows locations or DATA_DIR.
function matchLeadingBinary(cmd, binPattern) {
  if (!cmd) return null;
  const trimmed = String(cmd).trim();
  if (!trimmed) return null;

  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    const end = trimmed.indexOf(quote, 1);
    if (end === -1) return null;
    const exe = trimmed.slice(1, end);
    const after = trimmed.slice(end + 1);
    if (after && !/^\s/.test(after)) return null;
    return matchesBinaryName(exe, binPattern) ? { exe, rest: after.trim() } : null;
  }

  const firstSpace = trimmed.search(/\s/);
  const firstToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
  if (matchesBinaryName(firstToken, binPattern)) {
    return { exe: firstToken, rest: firstSpace === -1 ? "" : trimmed.slice(firstSpace).trim() };
  }

  const dataDir = getDataDir();
  if (dataDir && /\s/.test(dataDir)) {
    const prefix = dataDir.endsWith(path.sep) ? dataDir : `${dataDir}${path.sep}`;
    if (trimmed.startsWith(prefix)) {
      const tail = trimmed.slice(prefix.length);
      const tailSpace = tail.search(/\s/);
      const relExe = tailSpace === -1 ? tail : tail.slice(0, tailSpace);
      const fullExe = `${prefix}${relExe}`;
      if (matchesBinaryName(fullExe, binPattern)) {
        return { exe: fullExe, rest: tailSpace === -1 ? "" : tail.slice(tailSpace).trim() };
      }
    }
  }

  const winMatch = trimmed.match(
    new RegExp(
      `^([A-Za-z]:[\\\\/](?:(?!\\.exe(?:\\s|$))[^\\r\\n"])*?[\\\\/]${binPattern})(?:\\s+([\\s\\S]*))?$`,
      "i",
    ),
  );
  if (winMatch && /\.exe$/i.test(winMatch[1])) {
    return { exe: winMatch[1], rest: (winMatch[2] || "").trim() };
  }

  const unixHomeMatch = trimmed.match(
    new RegExp(
      `^(\\/(?:Users|home)\\/[^/\\r\\n"]+\\/[^\\s"]*[\\\\/]${binPattern})(?:\\s+([\\s\\S]*))?$`,
      "i",
    ),
  );
  if (unixHomeMatch) {
    return { exe: unixHomeMatch[1], rest: (unixHomeMatch[2] || "").trim() };
  }

  return null;
}

// Strips a leading `sudo` and its flag arguments (e.g. `-S -E`) so callers can
// inspect the wrapped executable.
function stripLeadingSudo(cmd) {
  if (!cmd) return "";
  const trimmed = String(cmd).trim();
  const sudoMatch = matchLeadingBinary(trimmed, "sudo");
  if (!sudoMatch?.rest) return trimmed;
  return sudoMatch.rest.replace(/^(?:-[A-Za-z-]+\s+)+/, "");
}

function tokenizeArgs(str) {
  const tokens = [];
  let i = 0;
  const s = String(str || "");
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    const quote = s[i];
    if (quote === '"' || quote === "'") {
      const end = s.indexOf(quote, i + 1);
      if (end === -1) {
        tokens.push(s.slice(i + 1));
        break;
      }
      tokens.push(s.slice(i + 1, end));
      i = end + 1;
    } else {
      let end = i;
      while (end < s.length && !/\s/.test(s[end])) end++;
      tokens.push(s.slice(i, end));
      i = end;
    }
  }
  return tokens;
}

// Extract the script path that Node/Bun executes from its argument string,
// ignoring flags like `--max-old-space-size=4096` or `-r preload.js`.
function extractNodeScriptArg(rest) {
  const tokens = tokenizeArgs(rest);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "--") return tokens[i + 1] || null;
    if (NODE_EVAL_FLAGS.has(tok)) return null;
    if (NODE_VALUE_FLAGS.has(tok)) {
      i++;
      continue;
    }
    if (tok.startsWith("-")) continue;
    if (
      !/\.[cm]?js$/i.test(tok) &&
      (/^[A-Za-z]:[\\/]/.test(tok) || /^\/(?:Users|home)\//.test(tok))
    ) {
      let combined = tok;
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].startsWith("-")) break;
        combined = `${combined} ${tokens[j]}`;
        if (/\.[cm]?js$/i.test(tokens[j])) return combined;
      }
    }
    return tok;
  }
  return null;
}

function normalizeScriptPath(p) {
  const trimmed = String(p || "").trim();
  if (!trimmed) return "";
  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "");
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function isMitmScriptPath(scriptPath, configuredPath = process.env.MITM_SERVER_PATH) {
  if (!scriptPath) return false;
  if (/(?:^|[\\/])mitm[\\/]server\.js$/i.test(scriptPath)) return true;
  if (configuredPath && String(configuredPath).trim()) {
    const normScript = normalizeScriptPath(scriptPath);
    const normConfigured = normalizeScriptPath(configuredPath);
    if (normScript === normConfigured) return true;
    if (
      !/^[a-z]:/i.test(scriptPath) &&
      !/^[a-z]:/i.test(configuredPath) &&
      path.resolve(scriptPath) === path.resolve(configuredPath)
    ) {
      return true;
    }
  }
  return false;
}

function extractSudoShellNodeScript(shellRest) {
  const tokens = tokenizeArgs(shellRest);
  if (tokens[0] !== "-c" || tokens.length < 2) return null;
  const inlineStr = tokens.length === 2 ? tokens[1] : shellRest.replace(/^\s*-c\s+/, "");
  let rest = inlineStr.trim();
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest)) {
    let i = rest.indexOf("=") + 1;
    while (i < rest.length && !/\s/.test(rest[i])) {
      if (rest[i] === "'" || rest[i] === '"') {
        const q = rest[i];
        const end = rest.indexOf(q, i + 1);
        if (end === -1) return null;
        i = end + 1;
      } else if (rest[i] === "\\" && i + 1 < rest.length) {
        i += 2;
      } else {
        i++;
      }
    }
    rest = rest.slice(i).trim();
  }
  const nodeMatch = matchLeadingBinary(rest, NODE_OR_BUN_BIN);
  if (!nodeMatch) return null;
  return extractNodeScriptArg(nodeMatch.rest);
}

function isMitmCommandLine(cmd, opts = {}) {
  if (!cmd) return false;
  const configuredPath = opts.configuredPath ?? process.env.MITM_SERVER_PATH;
  const trimmed = String(cmd).trim();
  const unwrapped = stripLeadingSudo(trimmed);

  const directNode = matchLeadingBinary(unwrapped, NODE_OR_BUN_BIN);
  if (directNode) {
    return isMitmScriptPath(extractNodeScriptArg(directNode.rest), configuredPath);
  }

  // Legacy sudo spawn runs `sudo -S -E sh -c "HOME='...' ... '/path/to/node' '/path/to/mitm/server.js'"`.
  if (unwrapped !== trimmed) {
    const shellMatch = matchLeadingBinary(unwrapped, "(?:sh|bash)");
    if (shellMatch) {
      return isMitmScriptPath(extractSudoShellNodeScript(shellMatch.rest), configuredPath);
    }
  }

  return false;
}

function isCloudflaredCommandLine(cmd) {
  return Boolean(matchLeadingBinary(cmd, CLOUDFLARED_BIN));
}

function isTailscaleCommandLine(cmd) {
  return Boolean(matchLeadingBinary(stripLeadingSudo(cmd), TAILSCALE_BIN));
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
// clean up host entries before dying, then re-verify ownership before escalating
// to SIGKILL. Returns true when the target process exited (or its PID was reused
// by a non-matching process), false if it stayed alive or could not be verified.
function killPrivilegedPid(pid, deps = {}) {
  if (!isPid(pid) || pid === (deps.selfPid ?? process.pid)) return false;
  const platform = deps.platform ?? process.platform;
  const execFile = deps.execFileSync ?? execFileSync;
  const killProcess = deps.processKill ?? ((p, sig) => process.kill(p, sig));
  const checkAlive = deps.isAlive ?? isAlive;
  const readCmd = deps.getCommandLine ?? getCommandLine;
  const matchCommandLine = deps.matchCommandLine;
  const wait = deps.waitForExit ?? ((p, ms) => waitForExit(p, ms, { checkAlive }));

  // Re-verify before force escalation so a PID reused during the grace period
  // is never sent SIGKILL.
  const verifyBeforeEscalation = () => {
    if (typeof matchCommandLine !== "function") return "match";
    const cmd = readCmd(pid);
    if (!cmd) return checkAlive(pid) ? "unverified" : "mismatch";
    return matchCommandLine(cmd) ? "match" : "mismatch";
  };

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
    if (wait(pid, 1500)) return true;

    const firstCheck = verifyBeforeEscalation();
    if (firstCheck !== "match") return firstCheck === "mismatch";
    try {
      execFile("taskkill", ["/F", "/T", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      });
    } catch {
      /* best effort */
    }
    if (wait(pid, 500)) return true;

    const secondCheck = verifyBeforeEscalation();
    if (secondCheck !== "match") return secondCheck === "mismatch";
    try {
      execFile(
        "powershell",
        ["-NonInteractive", "-WindowStyle", "Hidden", "-Command", `Stop-Process -Id ${pid} -Force`],
        { stdio: "ignore", windowsHide: true, timeout: 3000 },
      );
    } catch {
      /* best effort */
    }
    return wait(pid, 500);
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
  if (wait(pid, 1500)) return true;

  const check = verifyBeforeEscalation();
  if (check !== "match") return check === "mismatch";
  try {
    execFile("sudo", ["-n", "kill", "-9", String(pid)], { stdio: "ignore", timeout: 2000 });
  } catch {
    try {
      killProcess(pid, "SIGKILL");
    } catch {
      /* already dead or not ours */
    }
  }
  return wait(pid, 500);
}

// Kill the PID recorded in a plain-text PID file only when it is still alive
// and its command line matches the expected process. Deletes stale/corrupt/dead
// files, but retains the file when a live process's command line cannot be read
// or a kill attempt did not stop the verified process.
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
    let shouldUnlink = true;

    if (isPid(pid) && pid !== selfPid && checkAlive(pid)) {
      const cmd = readCmd(pid);
      if (!cmd) {
        shouldUnlink = !checkAlive(pid);
      } else if (matchCommandLine(cmd)) {
        try {
          const result = kill(pid, {
            matchCommandLine,
            getCommandLine: readCmd,
            isAlive: checkAlive,
            selfPid,
          });
          if (result === false) {
            shouldUnlink = false;
          } else {
            killed = true;
          }
        } catch {
          shouldUnlink = !checkAlive(pid);
        }
      }
    }

    if (shouldUnlink) {
      try {
        const current = readPlainPidFile(pidFile);
        if (current === pid) {
          fs.unlinkSync(pidFile);
        }
      } catch {
        /* best effort */
      }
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
