// CLI tool settings (claude, codex, droid, openclaw).
// A factory on client.js's transport (YAN-1100): a fresh client module (tests
// purge only client.js from the require cache) gets fresh transport state.

/**
 * @param {{ makeRequest: Function }} transport
 */
module.exports = function create({ makeRequest }) {
  // ============================================================================
  // CLI TOOLS API
  // ============================================================================

  /**
   * Get CLI tool settings
   * @param {string} tool - Tool name: claude | codex | droid | openclaw
   * @returns {Promise<Object>} { success, data: { installed, hasTokenhop, ... } }
   */
  async function getCliToolSettings(tool) {
    return makeRequest("GET", `/api/cli-tools/${tool}-settings`);
  }

  /**
   * Apply CLI tool settings (POST)
   * @param {string} tool - Tool name: claude | codex | droid | openclaw
   * @param {Object} body - Payload depends on tool
   * @returns {Promise<Object>} { success, data }
   */
  async function applyCliToolSettings(tool, body) {
    return makeRequest("POST", `/api/cli-tools/${tool}-settings`, body);
  }

  /**
   * Reset CLI tool settings (DELETE)
   * @param {string} tool - Tool name: claude | codex | droid | openclaw
   * @returns {Promise<Object>} { success, data }
   */
  async function resetCliToolSettings(tool) {
    return makeRequest("DELETE", `/api/cli-tools/${tool}-settings`);
  }

  return {
    getCliToolSettings,
    applyCliToolSettings,
    resetCliToolSettings,
  };
};
