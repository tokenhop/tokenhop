const http = require("http");
const https = require("https");
const crypto = require("crypto");
const fs = require("node:fs");
const path = require("node:path");
const { machineIdSync } = require("node-machine-id");
const { getDataDir } = require("../../../hooks/sqliteRuntime");

// Default configuration
const DEFAULT_CONFIG = {
  host: "localhost",
  port: 20128,
  protocol: "http:",
};

const CLI_TOKEN_HEADER = "x-9r-cli-token";
// YAN-377: new name for the same proof; both sent, old servers only read legacy.
const CLI_TOKEN_HEADER_V2 = "x-tokenhop-cli-token";
const CLI_TOKEN_SALT = "9r-cli-auth";

const MACHINE_ID_FILE = path.join(getDataDir(), "machine-id");
const AUTH_DIR = path.join(getDataDir(), "auth");
const CLI_SECRET_FILE = path.join(AUTH_DIR, "cli-secret");

let config = { ...DEFAULT_CONFIG };
// YAN-377: owner-selected workspace for provider/combo collection calls.
// Unset (single-user, or never picked) leaves every path pristine.
let selectedWorkspaceId;

function setSelectedWorkspace(workspaceId) {
  selectedWorkspaceId = workspaceId || undefined;
}

function scoped(pathname) {
  return selectedWorkspaceId === undefined
    ? pathname
    : `${pathname}${pathname.includes("?") ? "&" : "?"}workspaceId=${encodeURIComponent(selectedWorkspaceId)}`;
}
let cachedCliToken = null;
let cachedCliSecret = null;

// Read raw machineId from shared file (written by server) → guarantees token match
function loadRawMachineId() {
  try {
    const raw = fs.readFileSync(MACHINE_ID_FILE, "utf8").trim();
    if (raw) return raw;
  } catch {}
  try {
    return machineIdSync();
  } catch {
    return "";
  }
}

// Random secret shared with server via file → token unpredictable from machineId alone.
function loadCliSecret() {
  if (cachedCliSecret) return cachedCliSecret;
  try {
    cachedCliSecret = fs.readFileSync(CLI_SECRET_FILE, "utf8").trim();
    if (cachedCliSecret) return cachedCliSecret;
  } catch {}
  cachedCliSecret = crypto.randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    fs.writeFileSync(CLI_SECRET_FILE, cachedCliSecret, { mode: 0o600 });
  } catch {}
  return cachedCliSecret;
}

function getCliToken() {
  if (cachedCliToken !== null) return cachedCliToken;
  const raw = loadRawMachineId();
  const secret = loadCliSecret();
  cachedCliToken = raw
    ? crypto
        .createHash("sha256")
        .update(raw + CLI_TOKEN_SALT + secret)
        .digest("hex")
        .substring(0, 16)
    : "";
  return cachedCliToken;
}

/**
 * Configure API client
 * @param {Object} options - Configuration options
 * @param {string} options.host - API host
 * @param {number} options.port - API port
 * @param {string} options.protocol - Protocol (http: or https:)
 */
function configure(options = {}) {
  config = { ...config, ...options };
}

/**
 * Make HTTP request to API
 * @param {string} method - HTTP method
 * @param {string} path - API path
 * @param {Object} body - Request body (optional)
 * @returns {Promise<Object>} Response with { success, data/error }
 */
function makeRequest(method, path, body = null, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const httpModule = config.protocol === "https:" ? https : http;

    const options = {
      hostname: config.host,
      port: config.port,
      path: path,
      method: method,
      headers: {
        "Content-Type": "application/json",
        [CLI_TOKEN_HEADER]: getCliToken(),
        [CLI_TOKEN_HEADER_V2]: getCliToken(),
      },
    };

    // Add Content-Length for POST/PUT requests
    if (body && (method === "POST" || method === "PUT" || method === "PATCH")) {
      const bodyString = JSON.stringify(body);
      options.headers["Content-Length"] = Buffer.byteLength(bodyString);
    }

    const req = httpModule.request(options, (res) => {
      let data = "";

      res.on("data", (chunk) => {
        data += chunk;
      });

      res.on("end", () => {
        try {
          const parsed = data ? JSON.parse(data) : {};

          // Check if response indicates error
          if (res.statusCode >= 400 || parsed.error) {
            resolve({
              success: false,
              error: parsed.error || `HTTP ${res.statusCode}`,
              code: parsed.code,
              statusCode: res.statusCode,
            });
          } else {
            resolve({
              success: true,
              data: parsed,
              statusCode: res.statusCode,
            });
          }
        } catch (err) {
          resolve({
            success: false,
            error: `Failed to parse response: ${err.message}`,
          });
        }
      });
    });

    req.on("error", (err) => {
      resolve({
        success: false,
        error: `Network error: ${err.message}`,
      });
    });

    req.on("timeout", () => {
      req.destroy();
      resolve({
        success: false,
        error: "Request timeout",
      });
    });

    // Set timeout (default 30 seconds; callers can override per request)
    req.setTimeout(timeoutMs);

    // Write body if present
    if (body && (method === "POST" || method === "PUT" || method === "PATCH")) {
      req.write(JSON.stringify(body));
    }

    req.end();
  });
}

// ============================================================================
// DOMAIN MODULES (YAN-1100): each builds its calls on this transport.
// ============================================================================

const transport = { makeRequest, scoped };
const providers = require("./providersClient")(transport);
const keys = require("./keysClient")(transport);
const combos = require("./combosClient")(transport);
const cliTools = require("./cliToolsClient")(transport);
const settings = require("./settingsClient")(transport);
const models = require("./modelsClient")(transport);
const tunnel = require("./tunnelClient")(transport);

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  configure,
  setSelectedWorkspace,
  makeRequest,
  getDataDir,

  // Providers
  getProviders: providers.getProviders,
  getProviderById: providers.getProviderById,
  testProvider: providers.testProvider,
  deleteProvider: providers.deleteProvider,
  getProviderModels: providers.getProviderModels,

  // Connection aliases
  testConnection: providers.testProvider,
  deleteConnection: providers.deleteProvider,
  updateConnection: providers.updateConnection,

  // OAuth
  getOAuthAuthUrl: providers.getOAuthAuthUrl,
  exchangeOAuthCode: providers.exchangeOAuthCode,
  getOAuthDeviceCode: providers.getOAuthDeviceCode,
  pollOAuthToken: providers.pollOAuthToken,
  createApiKeyProvider: providers.createApiKeyProvider,

  // API Keys
  ...keys,

  // Combos
  ...combos,

  // CLI Tools
  ...cliTools,

  // Settings
  ...settings,

  // Tunnel
  ...tunnel,

  // Models
  ...models,

  // Provider Nodes (custom providers)
  getProviderNodes: providers.getProviderNodes,
  createProviderNode: providers.createProviderNode,
  updateProviderNode: providers.updateProviderNode,
  deleteProviderNode: providers.deleteProviderNode,
  validateProviderNode: providers.validateProviderNode,
};
