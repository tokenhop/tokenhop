/**
 * Outgoing connection grants (YAN-3177): list and revoke through the existing
 * GET /api/providers/[id]/grants and DELETE /api/providers/[id]/grants/[grantId]
 * routes. Revoking writes the connectionGrant.revoke audit row server-side and
 * takes effect on the next gateway request.
 */
import { activeOutgoingGrants } from "./sharing";

const base = (connectionId) => `/api/providers/${encodeURIComponent(connectionId)}/grants`;

async function failure(res, fallback) {
  const data = await res.json().catch(() => null);
  return new Error(data?.error || fallback);
}

/**
 * Active grants on one connection.
 * @param {string} connectionId
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<Array>}
 */
export async function listConnectionGrants(connectionId, fetchImpl = fetch) {
  const res = await fetchImpl(base(connectionId), { cache: "no-store" });
  if (!res.ok) throw await failure(res, "Could not load who has access.");
  const data = await res.json().catch(() => null);
  return activeOutgoingGrants(data?.grants);
}

/**
 * Revoke one grant on one connection.
 * @param {string} connectionId
 * @param {string} grantId
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<object|null>} the revoked grant metadata
 */
export async function revokeConnectionGrant(connectionId, grantId, fetchImpl = fetch) {
  const res = await fetchImpl(`${base(connectionId)}/${encodeURIComponent(grantId)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await failure(res, "Could not stop sharing.");
  const data = await res.json().catch(() => null);
  return data?.grant ?? null;
}
