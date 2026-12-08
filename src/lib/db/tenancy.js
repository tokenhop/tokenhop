// Tenancy classification of every table and kv scope (YAN-354, ADR-0001).
// SQLite has no row-level security, so tests/unit/tenancy-guard.test.js fails
// on any table or kv scope missing here, and on any repo function that reads a
// `scoped` table or kv scope without taking `ctx` first (or ending in
// `Unscoped`). Pure data: nothing reads it at runtime yet.
//
// Classes:
// - scoped: rows belong to a workspace or user; `scopeColumn` is the filter.
// - instance: one per instance, managed by admins only.
// - system: internal bookkeeping, never user data.
// - usage-attribution: usage rows; scoped views arrive with `issue`.
// - pending-scope: owned data still global today; `issue` scopes it. This list
//   must shrink to zero by M3.

export const TABLE_CLASSES = {
  _meta: { class: "system" },
  settings: {
    class: "instance",
    note: "instance row; split by YAN-362 into instance + workspace + user",
  },
  workspaceSettings: { class: "scoped", scopeColumn: "workspaceId" },
  userPreferences: { class: "scoped", scopeColumn: "userId" },
  providerConnections: {
    class: "scoped",
    scopeColumn: "workspaceId",
    note: "NULL until the owner bootstrap adopts rows into Default (YAN-361)",
  },
  providerNodes: { class: "scoped", scopeColumn: "workspaceId" },
  proxyPools: { class: "instance" },
  apiKeys: { class: "pending-scope", issue: "YAN-363" },
  combos: {
    class: "scoped",
    scopeColumn: "workspaceId",
    note: "NULL until owner bootstrap (YAN-364)",
  },
  kv: { class: "pending-scope", note: "classified per scope in KV_SCOPE_CLASSES" },
  // YAN-370: NULL workspaceId until owner bootstrap adopts rows into Default.
  // Writers are `*Unscoped`: their attribution is the resolved principal.
  usageHistory: { class: "scoped", scopeColumn: "workspaceId" },
  usageRollup: { class: "scoped", scopeColumn: "workspaceId", note: "'' until bootstrap" },
  usageComboRollup: { class: "scoped", scopeColumn: "workspaceId", note: "'' until bootstrap" },
  // YAN-424: pruned-history spend for budgets; written only by the retention job.
  usageBudgetCarry: { class: "scoped", scopeColumn: "workspaceId", note: "'' until bootstrap" },
  requestDetails: { class: "scoped", scopeColumn: "workspaceId" },
  users: { class: "instance", note: "admin-managed; self reads go through the session principal" },
  identities: { class: "scoped", scopeColumn: "userId" },
  // YAN-751: per-device sessions; a user only ever sees/revokes their own rows.
  sessions: { class: "scoped", scopeColumn: "userId" },
  workspaces: { class: "scoped", scopeColumn: "id", note: "visible through memberships" },
  memberships: { class: "scoped", scopeColumn: "workspaceId" },
  auditEvents: {
    class: "instance",
    note: "append-only; owner/admin read only (ADR-0002); workspaceId is a filter, NULL for login/host events",
  },
  invitations: { class: "scoped", scopeColumn: "workspaceId" },
  // YAN-365: one wrapped DEK per owning workspace. Deleting the workspace
  // destroys its key (crypto-shredding); rows are scoped, never shared.
  workspaceKeys: { class: "scoped", scopeColumn: "workspaceId" },
  // YAN-369: grantee workspace OR userId; owner side resolves via connectionId.
  connectionGrants: {
    class: "scoped",
    scopeColumn: "workspaceId",
    note: "grantee workspace OR userId; owner side via connectionId",
  },
  // YAN-372: managing workspace; NULL only for user-level (admin-managed) budgets.
  budgets: {
    class: "scoped",
    scopeColumn: "workspaceId",
    note: "NULL workspaceId = user-level budget, instance admin only",
  },
  // YAN-1832: notice claims follow their budget (FK cascade) and are read only
  // alongside budget rows the caller was already allowed to list.
  budgetNotices: {
    class: "scoped",
    scopeColumn: "budgetId",
    note: "visible through the budget it belongs to",
  },
  // YAN-1831: managed through budgetWebhooksRepo with live budgets.lower authority.
  budgetWebhooks: {
    class: "scoped",
    scopeColumn: "workspaceId",
    note: "one optional webhook per workspace; secret is a D10 credential leaf",
  },
  // YAN-422: sampled quota snapshot history; belongs to its connection (FK cascade)
  // and is read only for connections the caller is already authorized to access.
  quotaHistory: {
    class: "scoped",
    scopeColumn: "connectionId",
    note: "visible through the providerConnection it belongs to; never exported",
  },
  // YAN-2019: usage hub management keys, owner/admin managed (hash only).
  hubKeys: { class: "instance", note: "read-only usage hub keys; SHA-256 hash only" },
};

// Workspace kv scopes take the `ws:<workspaceId>/` key prefix when scoped.
export const KV_SCOPE_CLASSES = {
  modelAliases: { class: "scoped", scopeColumn: "key", note: "ws:<workspaceId>/ key prefix" },
  customModels: { class: "scoped", scopeColumn: "key", note: "ws:<workspaceId>/ key prefix" },
  mitmAlias: { class: "instance", note: "host MITM tooling (cli-tools routes)" },
  disabledModels: { class: "scoped", scopeColumn: "key", note: "ws:<workspaceId>/ key prefix" },
  cliToolSettings: { class: "pending-scope", issue: "YAN-374" },
  cliToolPresets: { class: "pending-scope", issue: "YAN-374" },
  pricing: { class: "instance" },
  gemini_thought_signatures: { class: "system", note: "upstream signature cache" },
  comboPins: {
    class: "system",
    note: "combo conversation pins (YAN-2468); the key's first segment is the workspace id",
  },
};

/**
 * Names missing from the registry.
 * @param {{ tables?: string[], kvScopes?: string[] }} found
 */
export function findUnclassified({ tables = [], kvScopes = [] } = {}) {
  return {
    tables: tables.filter((t) => !Object.hasOwn(TABLE_CLASSES, t)),
    kvScopes: kvScopes.filter((s) => !Object.hasOwn(KV_SCOPE_CLASSES, s)),
  };
}
