// The multi-user cardinality rule (YAN-768, YAN-909): an install is
// multi-user once it has 2+ active users. `principalScope()`,
// `multiUserActive()` and the gateway keyless check share it (other callers
// such as invitations and SSO provisioning use their own thresholds).
// Leaf module (no imports) so sync gateway code can use it without cycles.

/** Active users, counted synchronously on the given adapter. */
export function countActiveUsersSync(db) {
  return db.get(`SELECT COUNT(*) AS n FROM users WHERE status = 'active'`)?.n ?? 0;
}

/** True when `activeUsers` crosses the multi-user threshold (2+). */
export function isMultiUserCount(activeUsers) {
  return activeUsers >= 2;
}
