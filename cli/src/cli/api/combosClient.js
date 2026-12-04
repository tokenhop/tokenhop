// Model combos.
// A factory on client.js's transport (YAN-1100): a fresh client module (tests
// purge only client.js from the require cache) gets fresh transport state.

/**
 * @param {{ makeRequest: Function, scoped: Function }} transport
 */
module.exports = function create({ makeRequest, scoped }) {
  // ============================================================================
  // COMBOS API
  // ============================================================================

  /**
   * Get all combos
   * @returns {Promise<Object>} { success, data: { combos } }
   */
  async function getCombos() {
    return makeRequest("GET", scoped("/api/combos"));
  }

  /**
   * Get combo by ID
   * @param {string} id - Combo ID
   * @returns {Promise<Object>} { success, data: combo }
   */
  async function getComboById(id) {
    return makeRequest("GET", `/api/combos/${id}`);
  }

  /**
   * Create new combo
   * @param {Object} data - Combo data { name, models }
   * @returns {Promise<Object>} { success, data: combo }
   */
  async function createCombo(data) {
    return makeRequest("POST", scoped("/api/combos"), data);
  }

  /**
   * Update combo
   * @param {string} id - Combo ID
   * @param {Object} data - Update data { name?, models? }
   * @returns {Promise<Object>} { success, data: combo }
   */
  async function updateCombo(id, data) {
    return makeRequest("PUT", `/api/combos/${id}`, data);
  }

  /**
   * Delete combo
   * @param {string} id - Combo ID
   * @returns {Promise<Object>} { success, data: { success } }
   */
  async function deleteCombo(id) {
    return makeRequest("DELETE", `/api/combos/${id}`);
  }

  return {
    getCombos,
    getComboById,
    createCombo,
    updateCombo,
    deleteCombo,
  };
};
