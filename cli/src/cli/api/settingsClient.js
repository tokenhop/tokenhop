// Settings, auth recovery and key rotation.
// A factory on client.js's transport (YAN-1100): a fresh client module (tests
// purge only client.js from the require cache) gets fresh transport state.

/**
 * @param {{ makeRequest: Function }} transport
 */
module.exports = function create({ makeRequest }) {
  // ============================================================================
  // SETTINGS API
  // ============================================================================

  /**
   * Get settings
   * @returns {Promise<Object>} { success, data: settings }
   */
  async function getSettings() {
    return makeRequest("GET", "/api/settings");
  }

  /**
   * Update settings
   * @param {Object} data - Settings data
   * @returns {Promise<Object>} { success, data: settings }
   */
  async function updateSettings(data) {
    return makeRequest("PATCH", "/api/settings", data);
  }

  /**
   * Reset dashboard password to default (clears stored hash server-side)
   * @returns {Promise<Object>} { success }
   */
  async function resetPassword() {
    return makeRequest("POST", "/api/auth/reset-password");
  }

  /**
   * Mint a one-time owner setup token (ADR-0003, multi-user owner SSO linking).
   * Server responds 404 while users & teams is off.
   * @returns {Promise<Object>} { success, data: { token, expiresAt }, statusCode }
   */
  async function mintSetupToken() {
    return makeRequest("POST", "/api/auth/setup-token");
  }

  /**
   * GET /api/auth/status — auth modes, principal + workspaces, multiUserActive.
   * @returns {Promise<Object>} { success, data }
   */
  async function getAuthStatus() {
    return makeRequest("GET", "/api/auth/status");
  }

  /**
   * POST /api/auth/reset-mode — switch auth mode (YAN-377, CLI token = owner).
   * 409 OWNER_PASSWORD_REQUIRED: owner has no local password; retry with one.
   * @param {Object} body - { mode: "password", password?: string }
   * @returns {Promise<Object>} { success, data: { success, authMode, ownerPasswordSet } }
   */
  async function resetAuthMode(body) {
    return makeRequest("POST", "/api/auth/reset-mode", body);
  }

  /**
   * Rotate the instance master key (KEK) on the running server (YAN-365, owner
   * only, empty body). Server responds 404 while users & teams is off, 409 when
   * the root is env-managed, 503 when the rotation state is unavailable.
   * @returns {Promise<Object>} { success, data: { oldKid, newKid, dekCount, reminder }, statusCode }
   */
  async function rotateInstanceKey() {
    return makeRequest("POST", "/api/settings/keys/rotate", {}, { timeoutMs: 600000 });
  }

  /**
   * Rotate one workspace's DEK (YAN-365, owner only). Works under env-managed
   * roots; the response carries DEK kids and the rotated row count only.
   * @param {string} workspaceId
   * @returns {Promise<Object>} { success, data: { workspaceId, dekKid, oldDekKid, rotated }, statusCode }
   */
  async function rotateWorkspaceKey(workspaceId) {
    return makeRequest(
      "POST",
      `/api/workspaces/${encodeURIComponent(workspaceId)}/keys/rotate`,
      {},
      { timeoutMs: 600000 },
    );
  }

  return {
    getSettings,
    updateSettings,
    resetPassword,
    mintSetupToken,
    getAuthStatus,
    resetAuthMode,
    rotateInstanceKey,
    rotateWorkspaceKey,
  };
};
