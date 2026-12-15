/**
 * Mask API key showing only first and last characters
 * @param {string} key - API key to mask
 * @returns {string} Masked key
 */
function maskKey(key) {
  if (!key || key.length < 8) {
    return "***";
  }
  const firstChars = key.substring(0, 4);
  const lastChars = key.substring(key.length - 4);
  return `${firstChars}${"*".repeat(key.length - 8)}${lastChars}`;
}

/**
 * Format date to readable string
 * @param {Date|string|number} date - Date to format
 * @returns {string} Formatted date string
 */
function formatDate(date) {
  const d = new Date(date);
  if (isNaN(d.getTime())) {
    return "Invalid Date";
  }

  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hours = String(d.getHours()).padStart(2, "0");
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const seconds = String(d.getSeconds()).padStart(2, "0");

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

module.exports = { maskKey, formatDate };
