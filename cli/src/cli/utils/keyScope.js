// Key-management scope shared by the API Keys menu, the home header and CLI
// Tools Quick Setup (YAN-3513). Hashed storage needs a workspaceId on every
// key call and never returns a stored key's raw value.
const api = require("../api/client");
const workspace = require("../api/workspaceSelection");

/**
 * Resolve the key context: the owner-selected workspace when multi-user is on
 * (YAN-377), else the server's default context. A context for another
 * workspace than the selected one is rejected.
 * @returns {Promise<{success: boolean, data?: Object, error?: string}>}
 */
async function getKeyContext() {
  const selected = workspace.getSelectedWorkspaceId();
  const context = selected
    ? await api.makeRequest("GET", `/api/keys/context?workspaceId=${encodeURIComponent(selected)}`)
    : await api.getApiKeysContext();
  if (context.success && selected && context.data?.workspaceId !== selected) {
    return { success: false, error: "Invalid key context" };
  }
  return context;
}

const isHashed = (context) => context?.storage === "hashed";

/** True for a hashed key that still authenticates. */
const isUsable = (key) =>
  !key.revokedAt &&
  key.isActive !== false &&
  !(key.expiresAt && Date.parse(key.expiresAt) <= Date.now());

/**
 * List keys in the current scope. Legacy keys carry a raw `key`; hashed keys
 * carry metadata (`prefix`) only. Under hashed storage managers see the
 * workspace's keys and members their own; viewers get an empty list.
 * @returns {Promise<{success: boolean, hashed?: boolean, context?: Object, keys?: Object[], error?: string}>}
 */
async function listKeys() {
  const context = await getKeyContext();
  if (!context.success) return { success: false, error: context.error };
  const hashed = isHashed(context.data);
  if (hashed && !context.data.canManage && !context.data.canCreate) {
    return { success: true, hashed, context: context.data, keys: [] };
  }
  const result = hashed ? await api.getApiKeys(context.data.workspaceId) : await api.getApiKeys();
  if (!result.success) return { success: false, error: result.error };
  const keys = result.data.keys || [];
  return {
    success: true,
    hashed,
    context: context.data,
    keys: hashed ? keys.filter(isUsable) : keys,
  };
}

/**
 * Display label for a key: the raw value for legacy keys, otherwise the
 * name and server-side prefix. Never renders hashed key material.
 */
function keyLabel(key) {
  if (typeof key.key === "string") return key.key;
  return `${key.prefix || "***"} (${key.name || "unnamed"})`;
}

module.exports = { getKeyContext, isHashed, listKeys, keyLabel };
