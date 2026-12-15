// Model catalogs.
// A factory on client.js's transport (YAN-1100): a fresh client module (tests
// purge only client.js from the require cache) gets fresh transport state.

/**
 * @param {{ makeRequest: Function, scoped: Function }} transport
 */
module.exports = function create({ makeRequest, scoped }) {
  // ============================================================================
  // MODELS API
  // ============================================================================

  /**
   * Get the model catalog (internal API), scoped to the selected workspace
   * so its custom/disabled models match the connections the TUI shows.
   * @returns {Promise<Object>} { success, data: { models } }
   */
  async function getModels() {
    return makeRequest("GET", scoped("/api/models"));
  }

  /**
   * Get available models from active providers + combos (OpenAI compatible)
   * @returns {Promise<Object>} { success, data: { object, data: [...models] } }
   */
  async function getAvailableModels() {
    return makeRequest("GET", "/v1/models");
  }

  return {
    getModels,
    getAvailableModels,
  };
};
