// auto_vacuum comes first: it only takes effect on a database with no tables
// yet (new installs). Existing databases keep their mode (YAN-1243).
export const PRAGMA_SQL = `
PRAGMA auto_vacuum = INCREMENTAL;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 30000000;
PRAGMA cache_size = -64000;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

// Declarative current schema: what the migration chain in ./migrations/ must
// produce (a test checks the two match). syncSchemaFromTables() also adds
// missing tables/columns/indexes from it after the chain, as a safety net.
// Every change here needs a matching migration — see ./migrations/index.js.
export const TABLES = {
  _meta: {
    columns: {
      key: "TEXT PRIMARY KEY",
      value: "TEXT NOT NULL",
    },
  },
  settings: {
    columns: {
      id: "INTEGER PRIMARY KEY CHECK (id = 1)",
      data: "TEXT NOT NULL",
    },
  },
  providerConnections: {
    columns: {
      id: "TEXT PRIMARY KEY",
      provider: "TEXT NOT NULL",
      authType: "TEXT NOT NULL",
      name: "TEXT",
      email: "TEXT",
      priority: "INTEGER",
      isActive: "INTEGER DEFAULT 1",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
      // YAN-361 (migration 005): owning workspace and creator.
      workspaceId: "TEXT REFERENCES workspaces(id) ON DELETE CASCADE",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pc_provider ON providerConnections(provider)",
      "CREATE INDEX IF NOT EXISTS idx_pc_provider_active ON providerConnections(provider, isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pc_priority ON providerConnections(provider, priority)",
      "CREATE INDEX IF NOT EXISTS idx_pc_ws_provider ON providerConnections(workspaceId, provider)",
    ],
  },
  providerNodes: {
    columns: {
      id: "TEXT PRIMARY KEY",
      type: "TEXT",
      name: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
      workspaceId: "TEXT REFERENCES workspaces(id) ON DELETE CASCADE",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pn_type ON providerNodes(type)",
      "CREATE INDEX IF NOT EXISTS idx_pn_ws_type ON providerNodes(workspaceId, type)",
    ],
  },
  proxyPools: {
    columns: {
      id: "TEXT PRIMARY KEY",
      isActive: "INTEGER DEFAULT 1",
      testStatus: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pp_active ON proxyPools(isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pp_status ON proxyPools(testStatus)",
    ],
  },
  apiKeys: {
    columns: {
      id: "TEXT PRIMARY KEY",
      key: "TEXT UNIQUE NOT NULL",
      name: "TEXT",
      machineId: "TEXT",
      isActive: "INTEGER DEFAULT 1",
      createdAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ak_key ON apiKeys(key)"],
  },
  combos: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT NOT NULL",
      kind: "TEXT",
      models: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
      sortOrder: "INTEGER",
      // YAN-364 (migration 009): UNIQUE(workspaceId,name); NULL workspaceId until bootstrap adopts into Default
      workspaceId: "TEXT REFERENCES workspaces(id) ON DELETE CASCADE",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
    },
    constraints: ["UNIQUE (workspaceId, name)"],
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_combo_ws ON combos(workspaceId)",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_combo_name_legacy ON combos(name) WHERE workspaceId IS NULL",
    ],
  },
  kv: {
    columns: {
      scope: "TEXT NOT NULL",
      key: "TEXT NOT NULL",
      value: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (scope, key)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_kv_scope ON kv(scope)"],
  },
  usageHistory: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      apiKey: "TEXT",
      endpoint: "TEXT",
      promptTokens: "INTEGER DEFAULT 0",
      completionTokens: "INTEGER DEFAULT 0",
      cost: "REAL DEFAULT 0",
      status: "TEXT",
      tokens: "TEXT",
      meta: "TEXT",
      // YAN-370 (migration 014): attribution columns. `apiKey` is NULL from 014
      // on; the identity lives in apiKeyId. NULL workspace/user until bootstrap.
      workspaceId: "TEXT REFERENCES workspaces(id) ON DELETE SET NULL",
      userId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      apiKeyId: "TEXT",
      grantId: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_uh_ts ON usageHistory(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_provider ON usageHistory(provider)",
      "CREATE INDEX IF NOT EXISTS idx_uh_model ON usageHistory(model)",
      "CREATE INDEX IF NOT EXISTS idx_uh_conn ON usageHistory(connectionId)",
      "CREATE INDEX IF NOT EXISTS idx_uh_ws_ts ON usageHistory(workspaceId, timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_user_ts ON usageHistory(userId, timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_key_ts ON usageHistory(apiKeyId, timestamp DESC)",
      // YAN-372 (migration 016): grant-level budget spend.
      "CREATE INDEX IF NOT EXISTS idx_uh_grant_ts ON usageHistory(grantId, timestamp DESC)",
    ],
  },
  // YAN-370 (migration 014): daily rollup replacing the usageDaily blob. Null
  // dims are '' (SQLite NULLs are distinct in a composite primary key).
  usageRollup: {
    columns: {
      dateKey: "TEXT NOT NULL",
      workspaceId: "TEXT NOT NULL DEFAULT ''",
      userId: "TEXT NOT NULL DEFAULT ''",
      apiKeyId: "TEXT NOT NULL DEFAULT 'local-no-key'",
      provider: "TEXT NOT NULL DEFAULT ''",
      model: "TEXT NOT NULL DEFAULT ''",
      connectionId: "TEXT NOT NULL DEFAULT ''",
      endpoint: "TEXT NOT NULL DEFAULT ''",
      requests: "INTEGER NOT NULL DEFAULT 0",
      tokensIn: "INTEGER NOT NULL DEFAULT 0",
      tokensOut: "INTEGER NOT NULL DEFAULT 0",
      tokensCached: "INTEGER NOT NULL DEFAULT 0",
      cost: "REAL NOT NULL DEFAULT 0",
      // YAN-771 (migration 017): edit-prediction latency, see usageLatencyRollup.js.
      latencySumMs: "REAL NOT NULL DEFAULT 0",
      latencyCount: "INTEGER NOT NULL DEFAULT 0",
      emptyCount: "INTEGER NOT NULL DEFAULT 0",
      latencyRequests: "INTEGER NOT NULL DEFAULT 0",
      latencyHistogram: "TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0,0,0,0,0,0]'",
      // YAN-1226 (migration 021): token savings and last-use timestamp, see
      // usageSavingsRollup.js. Headline sums follow the history counting
      // rules; *BeforeEst may be negative on legacy rows.
      savingsSavedEst: "REAL NOT NULL DEFAULT 0",
      savingsBeforeEst: "REAL NOT NULL DEFAULT 0",
      savingsRequests: "INTEGER NOT NULL DEFAULT 0",
      rtkSavedEst: "REAL NOT NULL DEFAULT 0",
      rtkBeforeEst: "REAL NOT NULL DEFAULT 0",
      rtkRequests: "INTEGER NOT NULL DEFAULT 0",
      headroomSavedEst: "REAL NOT NULL DEFAULT 0",
      headroomBeforeEst: "REAL NOT NULL DEFAULT 0",
      headroomRequests: "INTEGER NOT NULL DEFAULT 0",
      pxpipeSavedEst: "REAL NOT NULL DEFAULT 0",
      pxpipeBeforeEst: "REAL NOT NULL DEFAULT 0",
      pxpipeRequests: "INTEGER NOT NULL DEFAULT 0",
      lastUsedAt: "TEXT NOT NULL DEFAULT ''",
    },
    primaryKey:
      "PRIMARY KEY (dateKey, workspaceId, userId, apiKeyId, provider, model, connectionId, endpoint)",
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ur_ws_date ON usageRollup(workspaceId, dateKey)",
      // YAN-424 (migration 019): usage retention walks distinct apiKeyId values.
      "CREATE INDEX IF NOT EXISTS idx_ur_key ON usageRollup(apiKeyId)",
      // YAN-1702 (migration 022): pruned-before-tracking probes only match
      // untracked rows; partial indexes keep the check out of the window scan.
      "CREATE INDEX IF NOT EXISTS idx_ur_untracked ON usageRollup(dateKey) WHERE requests > 0 AND lastUsedAt = ''",
      "CREATE INDEX IF NOT EXISTS idx_ur_untracked_ws ON usageRollup(workspaceId, dateKey) WHERE requests > 0 AND lastUsedAt = ''",
    ],
  },
  // YAN-1226 (migration 021): daily combo counts. Separate table: a request
  // carries both a provider/model grain and a combo name, so a comboName
  // column on usageRollup would split every measure row. Dims are exactly the
  // scopeSql dims; counting is independent of savings (every request with a
  // non-empty meta.comboName counts, truncated to 128 chars).
  usageComboRollup: {
    columns: {
      dateKey: "TEXT NOT NULL",
      workspaceId: "TEXT NOT NULL DEFAULT ''",
      userId: "TEXT NOT NULL DEFAULT ''",
      apiKeyId: "TEXT NOT NULL DEFAULT 'local-no-key'",
      comboName: "TEXT NOT NULL DEFAULT ''",
      requests: "INTEGER NOT NULL DEFAULT 0",
    },
    primaryKey: "PRIMARY KEY (dateKey, workspaceId, userId, apiKeyId, comboName)",
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ucr_ws_date ON usageComboRollup(workspaceId, dateKey)",
    ],
  },
  // YAN-424 (migration 019): settled spend of usageHistory rows pruned by the
  // retention job, so budget windows stay exact. `day` is the UTC date
  // (budget windows are UTC-aligned); null dims are '' like usageRollup.
  usageBudgetCarry: {
    columns: {
      day: "TEXT NOT NULL",
      workspaceId: "TEXT NOT NULL DEFAULT ''",
      userId: "TEXT NOT NULL DEFAULT ''",
      apiKeyId: "TEXT NOT NULL DEFAULT ''",
      grantId: "TEXT NOT NULL DEFAULT ''",
      usd: "REAL NOT NULL DEFAULT 0",
      tokens: "INTEGER NOT NULL DEFAULT 0",
      requests: "INTEGER NOT NULL DEFAULT 0",
      notionalUsd: "REAL NOT NULL DEFAULT 0",
    },
    primaryKey: "PRIMARY KEY (day, workspaceId, userId, apiKeyId, grantId)",
    // spentFor filters one scope column + day range.
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ubc_ws_day ON usageBudgetCarry(workspaceId, day)",
      "CREATE INDEX IF NOT EXISTS idx_ubc_user_day ON usageBudgetCarry(userId, day)",
      "CREATE INDEX IF NOT EXISTS idx_ubc_key_day ON usageBudgetCarry(apiKeyId, day)",
      "CREATE INDEX IF NOT EXISTS idx_ubc_grant_day ON usageBudgetCarry(grantId, day)",
    ],
  },
  requestDetails: {
    columns: {
      id: "TEXT PRIMARY KEY",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      status: "TEXT",
      data: "TEXT NOT NULL",
      workspaceId: "TEXT REFERENCES workspaces(id) ON DELETE SET NULL",
      userId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      apiKeyId: "TEXT",
      grantId: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_rd_ts ON requestDetails(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rd_provider ON requestDetails(provider)",
      "CREATE INDEX IF NOT EXISTS idx_rd_model ON requestDetails(model)",
      "CREATE INDEX IF NOT EXISTS idx_rd_conn ON requestDetails(connectionId)",
      "CREATE INDEX IF NOT EXISTS idx_rd_ws_ts ON requestDetails(workspaceId, timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rd_user_ts ON requestDetails(userId, timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rd_key_ts ON requestDetails(apiKeyId, timestamp DESC)",
    ],
  },
  // Users & teams identity and tenancy (migration 004, YAN-353).
  users: {
    columns: {
      id: "TEXT PRIMARY KEY",
      email: "TEXT UNIQUE COLLATE NOCASE",
      username: "TEXT UNIQUE COLLATE NOCASE",
      displayName: "TEXT",
      instanceRole: "TEXT NOT NULL CHECK (instanceRole IN ('owner', 'admin', 'user', 'pending'))",
      status: "TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled'))",
      passwordHash: "TEXT",
      sessionVersion: "INTEGER NOT NULL DEFAULT 1",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
      lastLoginAt: "TEXT",
      mustChangePassword: "INTEGER NOT NULL DEFAULT 0 CHECK (mustChangePassword IN (0, 1))",
      instanceRoleSource: "TEXT CHECK (instanceRoleSource IN ('idp'))",
    },
    indexes: [
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_owner ON users(instanceRole) WHERE instanceRole = 'owner'",
    ],
  },
  identities: {
    columns: {
      id: "TEXT PRIMARY KEY",
      userId: "TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE",
      provider: "TEXT NOT NULL CHECK (provider IN ('password', 'oidc', 'saml', 'header'))",
      issuer: "TEXT NOT NULL DEFAULT ''",
      subject: "TEXT NOT NULL",
      emailAtLink: "TEXT",
      createdAt: "TEXT NOT NULL",
      lastLoginAt: "TEXT",
    },
    constraints: ["UNIQUE (provider, issuer, subject)"],
    indexes: ["CREATE INDEX IF NOT EXISTS idx_identities_user ON identities(userId)"],
  },
  workspaces: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT NOT NULL",
      kind: "TEXT NOT NULL CHECK (kind IN ('personal', 'shared'))",
      createdBy: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_personal ON workspaces(createdBy) WHERE kind = 'personal'",
    ],
  },
  memberships: {
    columns: {
      workspaceId: "TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE",
      userId: "TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE",
      role: "TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'member', 'viewer'))",
      source: "TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'invite', 'idp'))",
      createdAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (workspaceId, userId)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(userId)"],
  },
  // Settings split (migration 008, YAN-362): explicit overrides only; the
  // `settings` blob remains the instance row and default.
  workspaceSettings: {
    columns: {
      workspaceId: "TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE",
      data: "TEXT NOT NULL DEFAULT '{}'",
      updatedAt: "TEXT",
    },
  },
  userPreferences: {
    columns: {
      userId: "TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE",
      data: "TEXT NOT NULL DEFAULT '{}'",
      updatedAt: "TEXT",
    },
  },
  // Audit log (migration 010, YAN-367). No FKs: events outlive users/workspaces.
  auditEvents: {
    columns: {
      id: "TEXT PRIMARY KEY",
      ts: "TEXT NOT NULL",
      actorUserId: "TEXT",
      actorApiKeyId: "TEXT",
      via: "TEXT",
      ip: "TEXT",
      workspaceId: "TEXT",
      action: "TEXT NOT NULL",
      targetType: "TEXT",
      targetId: "TEXT",
      before: "TEXT",
      after: "TEXT",
      result: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_audit_ws_ts ON auditEvents(workspaceId, ts)",
      "CREATE INDEX IF NOT EXISTS idx_audit_actor_ts ON auditEvents(actorUserId, ts)",
    ],
  },
  // Invitations (migration 012, YAN-360). Token stored as SHA-256 hex only.
  invitations: {
    columns: {
      id: "TEXT PRIMARY KEY",
      workspaceId: "TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE",
      role: "TEXT NOT NULL CHECK (role IN ('manager', 'member', 'viewer'))",
      email: "TEXT",
      tokenHash: "TEXT NOT NULL UNIQUE",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      createdAt: "TEXT NOT NULL",
      expiresAt: "TEXT NOT NULL",
      consumedAt: "TEXT",
      consumedByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      revokedAt: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_invitations_ws ON invitations(workspaceId, createdAt, id)",
    ],
  },
  // Workspace DEKs (migration 013, YAN-365). One wrapped data key per owning
  // workspace; the table stays empty until credential encryption activates.
  workspaceKeys: {
    columns: {
      workspaceId: "TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE",
      kid: "TEXT NOT NULL",
      wrappedDek: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
    },
  },
  // Connection grants (migration 015, YAN-369, ADR-0006). Exactly one of
  // workspaceId/userId names the grantee. budgetId is unwired (no FK; YAN-372).
  connectionGrants: {
    columns: {
      id: "TEXT PRIMARY KEY",
      connectionId: "TEXT NOT NULL REFERENCES providerConnections(id) ON DELETE CASCADE",
      workspaceId: "TEXT REFERENCES workspaces(id) ON DELETE CASCADE",
      userId: "TEXT REFERENCES users(id) ON DELETE CASCADE",
      allowedModels: "TEXT",
      rpm: "INTEGER",
      tpm: "INTEGER",
      budgetId: "TEXT",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      tosAcknowledgedAt: "INTEGER",
      createdAt: "INTEGER NOT NULL",
      revokedAt: "INTEGER",
    },
    constraints: ["CHECK ((workspaceId IS NULL) <> (userId IS NULL))"],
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_cg_conn ON connectionGrants(connectionId)",
      "CREATE INDEX IF NOT EXISTS idx_cg_ws ON connectionGrants(workspaceId)",
      "CREATE INDEX IF NOT EXISTS idx_cg_user ON connectionGrants(userId)",
      // One active grant per (connection, grantee): no ambiguous limits.
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_cg_active_ws ON connectionGrants(connectionId, workspaceId) WHERE revokedAt IS NULL AND workspaceId IS NOT NULL",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_cg_active_user ON connectionGrants(connectionId, userId) WHERE revokedAt IS NULL AND userId IS NOT NULL",
    ],
  },
  // Budgets (migration 016, YAN-372, ADR-0007). scopeId: key → apiKeys.id,
  // user → users.id, membership → "<workspaceId>:<userId>", workspace →
  // workspaces.id, grant → connectionGrants.id. workspaceId is the managing
  // workspace (the grant's owner side for grant budgets), NULL only for
  // user-level budgets (instance admin managed). One budget per scope+window.
  // connectionGrants.budgetId stays unwired: grant budgets key on scopeId.
  budgets: {
    columns: {
      id: "TEXT PRIMARY KEY",
      workspaceId: "TEXT REFERENCES workspaces(id) ON DELETE CASCADE",
      scopeType:
        "TEXT NOT NULL CHECK (scopeType IN ('key', 'user', 'membership', 'workspace', 'grant'))",
      scopeId: "TEXT NOT NULL",
      window: "TEXT NOT NULL CHECK (window IN ('day', 'week', 'month', 'total'))",
      limitUsd: "REAL CHECK (limitUsd IS NULL OR limitUsd >= 0)",
      limitTokens: "INTEGER CHECK (limitTokens IS NULL OR limitTokens >= 0)",
      limitRequests: "INTEGER CHECK (limitRequests IS NULL OR limitRequests >= 0)",
      softLimitPct: "INTEGER CHECK (softLimitPct IS NULL OR (softLimitPct BETWEEN 1 AND 100))",
      resetAt: "TEXT",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      createdAt: "TEXT NOT NULL",
    },
    constraints: [
      "CHECK (limitUsd IS NOT NULL OR limitTokens IS NOT NULL OR limitRequests IS NOT NULL)",
      "CHECK ((scopeType = 'user') = (workspaceId IS NULL))",
    ],
    indexes: [
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_budgets_scope_window ON budgets(scopeType, scopeId, window)",
      "CREATE INDEX IF NOT EXISTS idx_budgets_ws ON budgets(workspaceId)",
    ],
  },
  // Budget notice claims (migration 023, YAN-1832): the last window a soft or
  // hard notice was sent for, per budget and kind. The signature column holds
  // the budget's limits (+ softLimitPct for soft) when claimed: a mismatch
  // re-arms the notice. Deleted with the budget. Never exported; a snapshot
  // restore keeps the live claims of every budget id it keeps (YAN-1929), so
  // a restore repeats no notice in the current window unless it changes the
  // budget's limits (a new signature re-arms the notice, like any edit).
  budgetNotices: {
    columns: {
      budgetId: "TEXT NOT NULL REFERENCES budgets(id) ON DELETE CASCADE",
      kind: "TEXT NOT NULL CHECK (kind IN ('soft', 'hard'))",
      windowStart: "TEXT NOT NULL",
      signature: "TEXT NOT NULL",
      notifiedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (budgetId, kind)",
  },
  // Budget webhooks (migration 024, YAN-1831): one optional webhook per
  // workspace. `data` holds the signing secret as a D10 credential leaf
  // ({"secret": ...}), encrypted once credential encryption is active. Not
  // exported; deleted with the workspace, including by an instance snapshot
  // restore that replaces users & teams data (v2/v3; a legacy v1 restore keeps it).
  budgetWebhooks: {
    columns: {
      id: "TEXT PRIMARY KEY",
      workspaceId: "TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE",
      url: "TEXT NOT NULL",
      enabled: "INTEGER NOT NULL DEFAULT 1",
      data: "TEXT NOT NULL",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
  },
  // Usage hub management keys (migration 026, YAN-2019): read-only keys for
  // the T3 Code hub routes. SHA-256 keyHash only (never the raw key); revoked
  // rows stay as tombstones. Instance-level, owner/admin managed.
  hubKeys: {
    columns: {
      id: "TEXT PRIMARY KEY",
      keyHash: "TEXT UNIQUE NOT NULL",
      prefix: "TEXT NOT NULL",
      name: "TEXT",
      createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
      createdAt: "TEXT NOT NULL",
      lastUsedAt: "TEXT",
      revokedAt: "TEXT",
    },
  },
  // YAN-751: one row per signed-in device, keyed by the non-secret `sid` JWT
  // claim. userAgent/ip hold derived labels only (never the raw UA or full IP).
  // Soft revoke (revokedAt) stays as a tombstone until expiresAt.
  sessions: {
    columns: {
      id: "TEXT PRIMARY KEY",
      userId: "TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE",
      sv: "INTEGER NOT NULL",
      amr: "TEXT",
      userAgent: "TEXT",
      ip: "TEXT",
      createdAt: "TEXT NOT NULL",
      lastSeenAt: "TEXT",
      expiresAt: "TEXT NOT NULL",
      revokedAt: "TEXT",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_sessions_user_exp ON sessions(userId, expiresAt)"],
  },
  // Quota snapshot history (migration 025, YAN-422): rate-limited samples of
  // quota window utilization (no secrets) for startup snapshot restore, runway
  // forecasts, and 7d sparklines. Deleted with the connection; never exported.
  quotaHistory: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      connectionId: "TEXT NOT NULL REFERENCES providerConnections(id) ON DELETE CASCADE",
      provider: "TEXT NOT NULL",
      windowKind: "TEXT NOT NULL",
      quotaKey: "TEXT NOT NULL DEFAULT ''",
      usedFraction: "REAL NOT NULL CHECK (usedFraction >= 0 AND usedFraction <= 1)",
      resetsAt: "INTEGER NOT NULL DEFAULT 0",
      planTier: "TEXT",
      source: "TEXT NOT NULL DEFAULT 'probe'",
      ts: "INTEGER NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_qh_conn_ts ON quotaHistory(connectionId, ts DESC)",
      "CREATE INDEX IF NOT EXISTS idx_qh_conn_window_ts ON quotaHistory(connectionId, windowKind, ts DESC)",
      "CREATE INDEX IF NOT EXISTS idx_qh_ts ON quotaHistory(ts)",
    ],
  },
};

// YAN-363: the final hashed apiKeys shape, INERT here. Nothing reads it at
// runtime yet — the (later) switch-on migration rebuilds apiKeys into this
// definition and stamps _meta.apiKeysHashedVersion/apiKeysHashKid; until then
// TABLES.apiKeys above stays the legacy raw-key table, byte-identical.
// Hash-only (no raw `key`, no budgetId); user/workspace keys cascade,
// creator provenance SET NULL only, and usage attribution lives in
// usageHistory with no FK back to apiKeys (rows are tombstoned, not deleted).
export const HASHED_API_KEYS_TABLE = {
  columns: {
    id: "TEXT PRIMARY KEY",
    workspaceId: "TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE",
    userId: "TEXT REFERENCES users(id) ON DELETE CASCADE",
    createdByUserId: "TEXT REFERENCES users(id) ON DELETE SET NULL",
    keyHash: "TEXT UNIQUE NOT NULL",
    hashKid: "TEXT NOT NULL",
    prefix: "TEXT NOT NULL",
    name: "TEXT",
    machineId: "TEXT",
    legacy: "INTEGER NOT NULL DEFAULT 0",
    isActive: "INTEGER NOT NULL DEFAULT 1",
    revokedAt: "TEXT",
    allowedModels: "TEXT NOT NULL DEFAULT '[]'",
    allowedCombos: "TEXT NOT NULL DEFAULT '[]'",
    expiresAt: "TEXT",
    lastUsedAt: "TEXT",
    createdAt: "TEXT NOT NULL",
  },
  indexes: [
    "CREATE INDEX IF NOT EXISTS idx_ak_ws ON apiKeys(workspaceId)",
    "CREATE INDEX IF NOT EXISTS idx_ak_ws_user ON apiKeys(workspaceId, userId)",
    "CREATE INDEX IF NOT EXISTS idx_ak_kid ON apiKeys(hashKid)",
  ],
};

export function buildCreateTableSql(name, def) {
  const cols = Object.entries(def.columns).map(([k, v]) => `${k} ${v}`);
  if (def.primaryKey) cols.push(def.primaryKey);
  // Table-level constraints, e.g. "UNIQUE (workspaceId, name)" or a FOREIGN KEY.
  for (const c of def.constraints || []) cols.push(c);
  return `CREATE TABLE IF NOT EXISTS ${name} (${cols.join(", ")})`;
}
