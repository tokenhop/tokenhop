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

function matchDirPrefixPath(str, dir) {
  if (!dir || !/\s/.test(dir)) return null;
  const cleanDir = dir.replace(/[\\/]+$/, "");
  if (!cleanDir) return null;
  const isWinPath = /^[A-Za-z]:[\\/]/.test(cleanDir);
  const head = str.slice(0, cleanDir.length);
  const matchesDir = isWinPath ? head.toLowerCase() === cleanDir.toLowerCase() : head === cleanDir;
  if (!matchesDir) return null;
  const sep = str[cleanDir.length];
  if (sep !== "/" && sep !== "\\") return null;
  const tail = str.slice(cleanDir.length + 1);
  const tailSpace = tail.search(/\s/);
  const relPath = tailSpace === -1 ? tail : tail.slice(0, tailSpace);
  if (!relPath) return null;
  return {
    matched: `${str.slice(0, cleanDir.length + 1)}${relPath}`,
    rest: tailSpace === -1 ? "" : tail.slice(tailSpace).trim(),
  };
}

function matchExactPrefixPath(str, targetPath) {
  const cleanTarget = String(targetPath || "").trim();
  if (!cleanTarget || !/\s/.test(cleanTarget)) return null;
  const isWinPath = /^[A-Za-z]:[\\/]/.test(cleanTarget);
  const head = str.slice(0, cleanTarget.length);
  const matches = isWinPath
    ? head.toLowerCase() === cleanTarget.toLowerCase()
    : head === cleanTarget;
  if (!matches) return null;
  const next = str[cleanTarget.length];
  if (next && !/\s/.test(next)) return null;
  return {
    matched: head,
    rest: str.slice(cleanTarget.length).trim(),
  };
}

// Extract the leading executable and remaining argument string from a command line.
// Identifies argv[0] separately from arguments so relative args like
// `/usr/bin/vim bin/cloudflared` or `/home/editor bin/tools/cloudflared` are never
// consumed as part of the executable path, while preserving quoted paths, known
// DATA_DIR paths with spaces, and Windows Program Files `.exe` paths.
function matchLeadingBinary(cmd, binPattern, opts = {}) {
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

  const dataDir = opts.dataDir ?? getDataDir();
  const dataDirMatch = matchDirPrefixPath(trimmed, dataDir);
  if (dataDirMatch && matchesBinaryName(dataDirMatch.matched, binPattern)) {
    return { exe: dataDirMatch.matched, rest: dataDirMatch.rest };
  }

  // Unquoted Windows Program Files `.exe` path (e.g. `C:\Program Files\nodejs\node.exe`).
  const winProgramFilesMatch = trimmed.match(
    new RegExp(
      `^([A-Za-z]:[\\\\/]Program Files(?: \\(x86\\))?[\\\\/](?:(?!\\.exe(?:\\s|$))[^\\r\\n"])*?[\\\\/]${binPattern})(?:\\s+([\\s\\S]*))?$`,
      "i",
    ),
  );
  if (winProgramFilesMatch && /\.exe$/i.test(winProgramFilesMatch[1])) {
    return { exe: winProgramFilesMatch[1], rest: (winProgramFilesMatch[2] || "").trim() };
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

function nextToken(str, offset) {
  let i = offset;
  while (i < str.length && /\s/.test(str[i])) i++;
  if (i >= str.length) return null;
  const start = i;
  const quote = str[i];
  if (quote === '"' || quote === "'") {
    const end = str.indexOf(quote, i + 1);
    if (end === -1) return { value: str.slice(i + 1), start, nextIndex: str.length, quoted: true };
    return { value: str.slice(i + 1, end), start, nextIndex: end + 1, quoted: true };
  }
  while (i < str.length && !/\s/.test(str[i])) i++;
  return { value: str.slice(start, i), start, nextIndex: i, quoted: false };
}

function tokenizeArgs(str) {
  const tokens = [];
  const s = String(str || "");
  let offset = 0;
  let tok = nextToken(s, offset);
  while (tok) {
    tokens.push(tok.value);
    offset = tok.nextIndex;
    tok = nextToken(s, offset);
  }
  return tokens;
}

// Extract the script path that Node/Bun executes from its argument string,
// ignoring flags like `--max-old-space-size=4096` or `-r preload.js`.
// Never merges separate arguments (so `node /home/u/worker /app/src/mitm/server.js`
// resolves to `/home/u/worker`), while supporting quoted paths and unquoted paths
// matching DATA_DIR or configuredPath.
function extractNodeScriptArg(rest, opts = {}) {
  const s = String(rest || "");
  const dataDir = opts.dataDir ?? getDataDir();
  const configuredPath = opts.configuredPath;
  let offset = 0;
  let afterDoubleDash = false;

  while (offset < s.length) {
    const tok = nextToken(s, offset);
    if (!tok) return null;
    if (!afterDoubleDash && !tok.quoted) {
      if (tok.value === "--") {
        afterDoubleDash = true;
        offset = tok.nextIndex;
        continue;
      }
      if (NODE_EVAL_FLAGS.has(tok.value)) return null;
      if (NODE_VALUE_FLAGS.has(tok.value)) {
        const flagVal = nextToken(s, tok.nextIndex);
        if (!flagVal) return null;
        offset = flagVal.nextIndex;
        continue;
      }
      if (tok.value.startsWith("-")) {
        offset = tok.nextIndex;
        continue;
      }
    }
    if (tok.quoted) return tok.value;

    const remaining = s.slice(tok.start);
    const configuredMatch = matchExactPrefixPath(remaining, configuredPath);
    if (configuredMatch) return configuredMatch.matched;
    const dataDirMatch = matchDirPrefixPath(remaining, dataDir);
    if (dataDirMatch) return dataDirMatch.matched;

    return tok.value;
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

function extractSudoShellNodeScript(shellRest, opts = {}) {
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
  const nodeMatch = matchLeadingBinary(rest, NODE_OR_BUN_BIN, opts);
  if (!nodeMatch) return null;
  return extractNodeScriptArg(nodeMatch.rest, opts);
}

function isMitmCommandLine(cmd, opts = {}) {
  if (!cmd) return false;
  const configuredPath = opts.configuredPath ?? process.env.MITM_SERVER_PATH;
  const dataDir = opts.dataDir ?? getDataDir();
  const parseOpts = { configuredPath, dataDir };
  const trimmed = String(cmd).trim();
  const unwrapped = stripLeadingSudo(trimmed);

  const directNode = matchLeadingBinary(unwrapped, NODE_OR_BUN_BIN, parseOpts);
  if (directNode) {
    return isMitmScriptPath(extractNodeScriptArg(directNode.rest, parseOpts), configuredPath);
  }

  // Legacy sudo spawn runs `sudo -S -E sh -c "HOME='...' ... '/path/to/node' '/path/to/mitm/server.js'"`.
  if (unwrapped !== trimmed) {
    const shellMatch = matchLeadingBinary(unwrapped, "(?:sh|bash)", parseOpts);
    if (shellMatch) {
      return isMitmScriptPath(
        extractSudoShellNodeScript(shellMatch.rest, parseOpts),
        configuredPath,
      );
    }
  }

  return false;
}

function isCloudflaredCommandLine(cmd, opts = {}) {
  return Boolean(matchLeadingBinary(cmd, CLOUDFLARED_BIN, opts));
}

function isTailscaleCommandLine(cmd, opts = {}) {
  return Boolean(matchLeadingBinary(stripLeadingSudo(cmd), TAILSCALE_BIN, opts));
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
