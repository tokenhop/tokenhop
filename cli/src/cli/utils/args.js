const { parseArgs } = require("util");

const DEFAULT_PORT = 20128;
const DEFAULT_HOST = "0.0.0.0";

/** A --port value as a number; anything but an integer in 1..65535 throws. */
function parsePort(raw, ErrorType = Error) {
  const n = Number(raw);
  if (!/^\d+$/.test(String(raw ?? "")) || n < 1 || n > 65535) {
    throw new ErrorType(`Invalid --port "${raw}": expected an integer between 1 and 65535`);
  }
  return n;
}

function parseLauncherArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      port: { type: "string", short: "p" },
      host: { type: "string", short: "H" },
      // Accepted (and ignored) so existing scripts keep working: the launcher
      // never opens a browser on its own, only from the menu or tray. Not in --help.
      "no-browser": { type: "boolean", short: "n" },
      log: { type: "boolean", short: "l" },
      tray: { type: "boolean", short: "t" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });

  const port = values.port === undefined ? DEFAULT_PORT : parsePort(values.port);

  let host = DEFAULT_HOST;
  if (values.host !== undefined) {
    // Allow-list keeps host safe to embed in autostart plist/VBS/.desktop entries.
    if (!values.host || !/^[A-Za-z0-9.:%_-]+$/.test(values.host)) {
      throw new Error(`Invalid --host "${values.host}"`);
    }
    host = values.host;
  }

  return {
    port,
    host,
    noBrowser: values["no-browser"] || false,
    showLog: values.log || false,
    trayMode: values.tray || false,
    help: values.help || false,
    version: values.version || false,
  };
}

module.exports = { parseLauncherArgs, parsePort, DEFAULT_PORT, DEFAULT_HOST };
