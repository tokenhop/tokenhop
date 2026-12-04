// Tunnel status and toggles.
// A factory on client.js's transport (YAN-1100): a fresh client module (tests
// purge only client.js from the require cache) gets fresh transport state.

/**
 * @param {{ makeRequest: Function }} transport
 */
module.exports = function create({ makeRequest }) {
  // ============================================================================
  // TUNNEL API
  // ============================================================================

  /**
   * Get tunnel status
   * @returns {Promise<Object>} { success, data: { enabled, tunnelUrl, shortId, running } }
   */
  async function getTunnelStatus() {
    return makeRequest("GET", "/api/tunnel/status");
  }

  /**
   * Enable tunnel
   * @returns {Promise<Object>} { success, data: { tunnelUrl, shortId } }
   */
  async function enableTunnel() {
    return makeRequest("POST", "/api/tunnel/enable");
  }

  /**
   * Disable tunnel
   * @returns {Promise<Object>} { success, data: { success } }
   */
  async function disableTunnel() {
    return makeRequest("POST", "/api/tunnel/disable");
  }

  return {
    getTunnelStatus,
    enableTunnel,
    disableTunnel,
  };
};
