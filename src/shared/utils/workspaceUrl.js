/**
 * Append `workspaceId` to a dashboard API URL; no workspace keeps the legacy
 * URL (switch off, or a single user).
 * @param {string} url
 * @param {string|null|undefined} workspaceId
 * @returns {string}
 */
export function withWorkspace(url, workspaceId) {
  if (!workspaceId) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}workspaceId=${encodeURIComponent(workspaceId)}`;
}
