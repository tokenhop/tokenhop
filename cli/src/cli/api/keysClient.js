// Gateway API keys (legacy and hashed storage).
// A factory on client.js's transport (YAN-1100): a fresh client module (tests
// purge only client.js from the require cache) gets fresh transport state.

/**
 * @param {{ makeRequest: Function }} transport
 */
module.exports = function create({ makeRequest }) {
  // ============================================================================
  // API KEYS API
  // ============================================================================

  /**
   * Encode an optional workspaceId query for hashed-storage management routes.
   * No workspaceId → path unchanged (pristine legacy request).
   */
  function withWorkspace(path, workspaceId) {
    return workspaceId === undefined
      ? path
      : `${path}?workspaceId=${encodeURIComponent(workspaceId)}`;
  }

  /**
   * Get the authenticated key-management context: storage mode, workspace and
   * capabilities. Existing CLI token transport (makeRequest) reused as-is.
   *
   * Context 401 ordinarily means the ordinary off-legacy install with no
   * principal; there and only there the menu may keep legacy behavior — but
   * only after the legacy collection itself confirms the pristine envelope
   * (no `storage` field, `keys[]` each carrying raw `key`).
   * @returns {Promise<Object>} { success, data: context|{storage:'legacy'} }
   */
  async function getApiKeysContext() {
    const result = await makeRequest("GET", "/api/keys/context");
    if (!result.success) {
      // Ordinary users-off legacy installs have no principal for context.
      // Only a confirmed legacy collection permits this narrow fallback.
      if (result.statusCode !== 401) return result;
      const legacy = await getApiKeys();
      if (
        legacy.success &&
        legacy.data.storage === undefined &&
        Array.isArray(legacy.data.keys) &&
        legacy.data.keys.every((key) => typeof key.key === "string")
      ) {
        return { success: true, data: { storage: "legacy" } };
      }
      return result;
    }
    const ctx = result.data;
    if (
      !["legacy", "hashed"].includes(ctx.storage) ||
      typeof ctx.workspaceId !== "string" ||
      !ctx.workspaceId.trim() ||
      [ctx.canCreate, ctx.canManage, ctx.canCreateService].some(
        (value) => typeof value !== "boolean",
      )
    ) {
      return { success: false, error: "Invalid key context" };
    }
    return result;
  }

  /**
   * Get all API keys — pristine legacy shape `getApiKeys()`.
   * Hashed storage threads the context workspaceId: `getApiKeys(workspaceId)`.
   */
  async function getApiKeys(workspaceId) {
    return makeRequest("GET", withWorkspace("/api/keys", workspaceId));
  }

  async function getApiKeyById(id, workspaceId) {
    if (!id) return { success: false, error: "Key ID is required" };
    return makeRequest("GET", withWorkspace(`/api/keys/${id}`, workspaceId));
  }

  /**
   * Create new API key — pristine legacy shape `createApiKey(name)`.
   * Hashed storage: `createApiKey(name, { workspaceId, type })`; only `type`
   * and the trimmed name are sent.
   */
  async function createApiKey(name, options) {
    if (options === undefined) return makeRequest("POST", "/api/keys", { name });
    const { workspaceId, type = "user", userId } = options;
    if (typeof workspaceId !== "string" || !workspaceId.trim()) {
      return { success: false, error: "Workspace ID is required" };
    }
    if (type !== "user" && type !== "service") {
      return { success: false, error: "Invalid key type" };
    }
    if (userId !== undefined && (type !== "user" || typeof userId !== "string" || !userId.trim())) {
      return { success: false, error: "Invalid key owner (--user needs a user key)" };
    }
    if (typeof name !== "string" || !name.trim()) {
      return { success: false, error: "Invalid key name" };
    }
    return makeRequest("POST", withWorkspace("/api/keys", workspaceId), {
      type,
      name: name.trim(),
      ...(userId !== undefined && { userId }),
    });
  }

  /**
   * Delete API key — pristine legacy shape `deleteApiKey(id)`.
   * Second arg workspaceId threads the hashed query param with no body.
   */
  async function deleteApiKey(id, workspaceId) {
    if (!id) return { success: false, error: "Key ID is required" };
    return makeRequest("DELETE", withWorkspace(`/api/keys/${id}`, workspaceId));
  }

  return {
    getApiKeysContext,
    getApiKeys,
    getApiKeyById,
    createApiKey,
    deleteApiKey,
  };
};
