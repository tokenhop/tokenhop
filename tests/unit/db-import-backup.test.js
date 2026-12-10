// YAN-363: pre-import backup. importDb must take a complete, private,
// verified pre-import-* snapshot AFTER root/preflight validation and BEFORE
// either destructive txn; backup failure aborts with zero mutation, preflight
// failure creates no backup, and pruneOldBackups never deletes pre-import
// copies. Real adapter + real isolated DATA_DIR (tests/vitest.config.js).
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as driver from "@/lib/db/driver.js";
const getAdapter = driver.getAdapter;
import * as dbApi from "@/lib/db/index.js";
import { BACKUPS_DIR } from "@/lib/db/paths.js";
import { __setFreeBytesProbeForTests } from "@/lib/db/stagingFiles.js";
import {
  PRE_IMPORT_BACKUP_PREFIX,
  UNVERIFIED_BACKUP_MARKER,
  makeBackupDir,
  makeProtectedBackupDir,
  markBackupUnverified,
  pruneOldBackups,
} from "@/lib/db/backup.js";
import * as credentialMaintenance from "@/lib/db/credentialMaintenance.js";
import { deriveApiKeyHashKey, hashApiKey, masterKeyId } from "@/lib/security/masterKey.js";

vi.mock("@/lib/auth/apiKeyPrincipal.js", () => ({
  clearApiKeyPrincipalCache: vi.fn(),
}));

// These YAN-365 fixtures assert the pre-Users & teams compatibility contract.
vi.mock("@/lib/users/featureSwitch.js", () => ({ isMultiUserEnabled: vi.fn(async () => false) }));

const NOW = "2026-10-03T00:00:00.000Z";
const MASTER = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256));
const OTHER_MASTER = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 11 + 5) % 256));
const KID = masterKeyId(MASTER);
const HASH_KEY = deriveApiKeyHashKey(MASTER);
const RAW_H = "th_HASHEDGATEWAYTOKENxxxxxxxxxxxxxxx";
const RAW_L = "th_LEGACYPLAINTEXTTOKENxxxxxxxxxxxxxxx";
const digest = (raw, key = HASH_KEY) => hashApiKey(raw, key);
const WS = "ws-default";

let db;
const one = (sql) => db.get(sql);
const tableDump = () =>
  JSON.stringify({
    apiKeys: db.all("SELECT * FROM apiKeys"),
    users: db.all("SELECT * FROM users"),
    connections: db.all("SELECT * FROM providerConnections"),
    combos: db.all("SELECT * FROM combos"),
    settings: db.all("SELECT * FROM settings"),
    kv: db.all("SELECT * FROM kv"),
    meta: db.all("SELECT * FROM _meta"),
  });
const preImportDirs = () =>
  fs
    .readdirSync(BACKUPS_DIR)
    .filter((n) => n.startsWith("pre-import-"))
    .map((n) => path.join(BACKUPS_DIR, n));

// Read-only SQLite open for backup content assertions (node:sqlite ≥22.5).
async function openRo(file) {
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(file, { readOnly: true });
}

// Legacy instance: raw-key apiKeys table, one connection, one request row.
function seedLegacyInstance() {
  db.exec(`DROP TABLE IF EXISTS apiKeys`);
  db.exec(`CREATE TABLE apiKeys (
    id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT, machineId TEXT,
    isActive INTEGER DEFAULT 1, createdAt TEXT NOT NULL)`);
  db.run(`DELETE FROM _meta WHERE key IN ('apiKeysHashedVersion','apiKeysHashKid')`);
  db.run(`DELETE FROM providerConnections`);
  db.run(`DELETE FROM combos`);
  db.run(
    `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
     VALUES('conn-live', 'openai', 'api_key', 'Live', NULL, 1, 1, ?, ?, ?)`,
    [JSON.stringify({ accessToken: "sk-live-cred" }), NOW, NOW],
  );
  db.run(`INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt) VALUES(?,?,?,?,?,?)`, [
    "legacy-live",
    RAW_L,
    "Live runner",
    "machine-1",
    1,
    NOW,
  ]);
  db.run(`DELETE FROM requestDetails`);
  db.run(
    `INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES('rd-1', ?, 'openai', 'gpt-4o', NULL, 'ok', ?)`,
    [NOW, JSON.stringify({ model: "gpt-4o" })],
  );
  db.run(`DELETE FROM kv WHERE scope = 'cliToolPresets'`);
}

function legacyPayload() {
  return {
    schemaVersion: 1,
    apiKeys: [{ id: "legacy-new", key: RAW_L, name: "Imported", isActive: true, createdAt: NOW }],
    cliToolPresets: { apiKeys: [{ name: "CI", key: RAW_L }] },
    providerConnections: [
      {
        id: "conn-imported",
        provider: "anthropic",
        authType: "api_key",
        name: "Imported",
        isActive: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    combos: [{ id: "combo-new", name: "New", kind: null, models: [], createdAt: NOW }],
  };
}

// Hashed instance (same shape as gateway-key-transfer.test.js).
function seedHashedInstance() {
  db.exec(`DROP TABLE IF EXISTS apiKeys`);
  db.exec(`CREATE TABLE apiKeys (
    id TEXT PRIMARY KEY, workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    userId TEXT REFERENCES users(id) ON DELETE CASCADE,
    createdByUserId TEXT REFERENCES users(id) ON DELETE SET NULL,
    keyHash TEXT UNIQUE NOT NULL, hashKid TEXT NOT NULL, prefix TEXT NOT NULL, name TEXT,
    machineId TEXT, legacy INTEGER NOT NULL DEFAULT 0, isActive INTEGER NOT NULL DEFAULT 1,
    revokedAt TEXT, allowedModels TEXT NOT NULL DEFAULT '[]', allowedCombos TEXT NOT NULL DEFAULT '[]',
    expiresAt TEXT, lastUsedAt TEXT, createdAt TEXT NOT NULL)`);
  db.exec(
    `DELETE FROM memberships; DELETE FROM identities; DELETE FROM workspaces; DELETE FROM users;
     DELETE FROM _meta WHERE key IN ('apiKeysHashedVersion','apiKeysHashKid','defaultWorkspaceId')`,
  );
  db.run(
    `INSERT INTO users(id, email, username, displayName, instanceRole, status, passwordHash, sessionVersion, createdAt, updatedAt, lastLoginAt)
     VALUES('owner', 'owner@x.test', 'owner', 'owner', 'owner', 'active', 'h', 1, ?, ?, NULL)`,
    [NOW, NOW],
  );
  db.run(
    `INSERT INTO workspaces(id, name, kind, createdBy, createdAt, updatedAt) VALUES(?, 'Default', 'shared', 'owner', ?, ?)`,
    [WS, NOW, NOW],
  );
  db.run(
    `INSERT INTO memberships(workspaceId, userId, role, source, createdAt) VALUES(?, 'owner', 'owner', 'manual', ?)`,
    [WS, NOW],
  );
  db.run(
    `INSERT INTO apiKeys(id, workspaceId, userId, createdByUserId, keyHash, hashKid, prefix, name, legacy, isActive, allowedModels, createdAt)
     VALUES('hk-live', ?, 'owner', 'owner', ?, ?, ?, 'Live', 0, 1, '[]', ?)`,
    [WS, digest(RAW_H), KID, "th_HA", NOW],
  );
  db.run(
    `INSERT INTO _meta(key, value) VALUES ('apiKeysHashedVersion','1'), ('apiKeysHashKid',?), ('defaultWorkspaceId',?)`,
    [KID, WS],
  );
}

async function importAndCapture(payload, opts) {
  const before = tableDump();
  const result = await dbApi.importDb(payload, { ...opts, returnSnapshot: true });
  const dirs = preImportDirs();
  expect(dirs).toHaveLength(1);
  return { result, backupDir: dirs[0], before };
}

beforeEach(async () => {
  db = await getAdapter();
  db.exec("DROP TABLE IF EXISTS gatewayVideoJobs");
  db.exec(`DELETE FROM kv WHERE scope = 'cliToolPresets'`);
  vi.clearAllMocks();
  // Fresh BACKUPS_DIR so preImportDirs() counts only this test's backup.
  fs.rmSync(BACKUPS_DIR, { recursive: true, force: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
});

describe("import return value and disk preflight", () => {
  beforeEach(seedLegacyInstance);

  it("resolves undefined by default and the snapshot only with returnSnapshot", async () => {
    await expect(dbApi.importDb(legacyPayload())).resolves.toBeUndefined();
    const snapshot = await dbApi.importDb(legacyPayload(), { returnSnapshot: true });
    expect(snapshot).toMatchObject({ schemaVersion: expect.any(Number) });
    expect(Array.isArray(snapshot.combos)).toBe(true);
  });

  it("fails IMPORT_DISK_INSUFFICIENT before any mutation or backup", async () => {
    const before = tableDump();
    __setFreeBytesProbeForTests(() => 1024 * 1024);
    try {
      await expect(dbApi.importDb(legacyPayload())).rejects.toMatchObject({
        code: "IMPORT_DISK_INSUFFICIENT",
      });
    } finally {
      __setFreeBytesProbeForTests(null);
    }
    expect(tableDump()).toBe(before);
    expect(preImportDirs()).toHaveLength(0);
  });
});

describe("import durability: cache cleared only after a proven flush", () => {
  beforeEach(seedLegacyInstance);

  it("successful import clears the schema memo after the durable flush", async () => {
    const schema = await import("@/lib/db/helpers/apiKeysSchema.js");
    const clearSpy = vi.spyOn(schema, "clearApiKeysSchemaCache");
    try {
      await dbApi.importDb(legacyPayload());
      expect(clearSpy).toHaveBeenCalledWith(db);
    } finally {
      clearSpy.mockRestore();
    }
    expect(credentialMaintenance.isCredentialMaintenancePoisoned(db)).toBe(false);
  });

  it("failed durability poisons, never clears, and fences later writes", async () => {
    // Derived object = its own poison state; shared adapter stays clean.
    const wrapper = Object.create(db);
    const realGet = db.get.bind(db);
    wrapper.get = (sql, params) =>
      sql === "PRAGMA wal_checkpoint(FULL)"
        ? { busy: 1, log: 2, checkpointed: 0 }
        : realGet(sql, params);
    const schema = await import("@/lib/db/helpers/apiKeysSchema.js");
    const clearSpy = vi.spyOn(schema, "clearApiKeysSchemaCache");
    const adapterSpy = vi.spyOn(driver, "getAdapter").mockResolvedValue(wrapper);
    try {
      await expect(dbApi.importDb(legacyPayload())).rejects.toMatchObject({
        code: "IMPORT_FLUSH_FAILED",
      });
      expect(clearSpy).not.toHaveBeenCalled();
      expect(credentialMaintenance.isCredentialMaintenancePoisoned(wrapper)).toBe(true);
      expect(() => wrapper.run("DELETE FROM combos")).toThrow(/blocked until restart/);
    } finally {
      adapterSpy.mockRestore();
      clearSpy.mockRestore();
    }
    expect(credentialMaintenance.isCredentialMaintenancePoisoned(db)).toBe(false);
  });
});

describe("pre-import backup (legacy instance)", () => {
  beforeEach(seedLegacyInstance);

  it("creates a complete private verified backup of the pre-import state", async () => {
    const { backupDir, before } = await importAndCapture(legacyPayload());

    // Private modes: 0700 dir, 0600 file.
    const file = path.join(backupDir, "data.sqlite");
    expect(fs.statSync(backupDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    // Content = the LIVE pre-import state, not the imported replacement.
    const ro = await openRo(file);
    try {
      const conn = ro.prepare("SELECT id, name FROM providerConnections").get();
      expect(conn).toEqual({ id: "conn-live", name: "Live" });
      const key = ro.prepare("SELECT id, key FROM apiKeys").get();
      expect(key).toEqual({ id: "legacy-live", key: RAW_L });
      expect(ro.prepare("SELECT COUNT(*) AS c FROM requestDetails").get().c).toBe(1); // complete
      expect(ro.prepare("SELECT COUNT(*) AS c FROM combos").get().c).toBe(0);
    } finally {
      ro.close();
    }

    // Live DB was replaced by the import; the dump proves they differ.
    expect(one(`SELECT id FROM providerConnections`).id).toBe("conn-imported");
    expect(before).not.toBe(tableDump());
  });

  it("no mutation window between snapshot and transaction (queued write lands post-txn)", async () => {
    // Deterministic gap proof: the moment the snapshot file is written, queue
    // a microtask that inserts a rogue combo. If any await separated snapshot
    // -> verify -> transaction, the microtask would run in the gap and the
    // destructive txn would wipe the rogue row. With a synchronous path the
    // microtask can only run after the txn commits, so the rogue row survives
    // in the live DB while the backup (taken before it) lacks it.
    const fsyncSync = fs.fsyncSync;
    let queued = false;
    const spy = vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      const result = fsyncSync(fd);
      const stat = fs.fstatSync(fd);
      if (
        !queued &&
        stat.isFile() &&
        preImportDirs().some((dir) => {
          // The unverified marker is fsynced before data.sqlite exists.
          const backup = fs.statSync(path.join(dir, "data.sqlite"), { throwIfNoEntry: false });
          return backup?.dev === stat.dev && backup?.ino === stat.ino;
        })
      ) {
        queued = true;
        queueMicrotask(() => {
          db.run(
            `INSERT INTO combos(id, name, kind, models, createdAt, updatedAt) VALUES('combo-rogue', 'Rogue', NULL, '[]', ?, ?)`,
            [NOW, NOW],
          );
        });
      }
      return result;
    });
    try {
      await dbApi.importDb(legacyPayload());
    } finally {
      spy.mockRestore();
    }
    expect(queued).toBe(true);
    // Rogue survived: it ran after the txn committed.
    expect(one(`SELECT id FROM combos WHERE id = 'combo-rogue'`).id).toBe("combo-rogue");
    expect(one(`SELECT id FROM combos WHERE id = 'combo-new'`).id).toBe("combo-new");
    // Backup predates the rogue write: combos table is empty there.
    const ro = await openRo(path.join(preImportDirs()[0], "data.sqlite"));
    try {
      expect(ro.prepare("SELECT COUNT(*) AS c FROM combos").get().c).toBe(0);
    } finally {
      ro.close();
    }
  });

  it("backup failure aborts with zero mutation", async () => {
    const before = tableDump();
    fs.rmSync(BACKUPS_DIR, { recursive: true, force: true });
    fs.writeFileSync(BACKUPS_DIR, "not-a-dir"); // sabotage: prefix dir cannot exist
    await expect(dbApi.importDb(legacyPayload())).rejects.toMatchObject({
      code: "IMPORT_BACKUP_FAILED",
    });
    expect(tableDump()).toBe(before); // untouched
    expect(one(`SELECT id FROM apiKeys WHERE id = 'legacy-live'`).id).toBe("legacy-live");
    fs.rmSync(BACKUPS_DIR, { force: true });
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  });

  it("corrupt backup bytes abort with zero mutation, not just a size check", async () => {
    // Corrupt the SQLite header AFTER the write and fsync, BEFORE quick_check
    // reads it (node:sqlite skips the writeFileSync path): the size stays
    // plausible, so the integrity gate must be what refuses it.
    const fsyncSync = fs.fsyncSync;
    const spy = vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      const src = fs.fstatSync(fd);
      for (const d of preImportDirs()) {
        const file = path.join(d, "data.sqlite");
        if (src.dev === fs.statSync(file).dev && src.ino === fs.statSync(file).ino) {
          fs.writeSync(fd, Buffer.from("XXXXXXXXSQLite f"), 0, 16, 0);
        }
      }
      return fsyncSync(fd);
    });
    const before = tableDump();
    try {
      await expect(dbApi.importDb(legacyPayload())).rejects.toMatchObject({
        code: "IMPORT_BACKUP_FAILED",
      });
    } finally {
      spy.mockRestore();
    }
    expect(tableDump()).toBe(before);
  });

  it("preflight failure creates no backup", async () => {
    const before = tableDump();
    const payload = legacyPayload();
    payload.apiKeys[0].key = ""; // malformed: raw key required
    await expect(dbApi.importDb(payload)).rejects.toThrow();
    expect(preImportDirs()).toEqual([]);
    expect(tableDump()).toBe(before);
  });

  it("successful import clears the real MITM sudo cache (CJS default/named shape)", async () => {
    const mitm = await import("@/mitm/manager.js");
    const setter = mitm?.default?.setCachedPassword ?? mitm?.setCachedPassword;
    expect(typeof setter).toBe("function");
    setter("cached-sudo-sentinel");
    expect((mitm.default ?? mitm).getCachedPassword()).toBe("cached-sudo-sentinel");
    await dbApi.importDb(legacyPayload());
    expect((mitm.default ?? mitm).getCachedPassword()).toBeNull();
  });

  it("a verified pre-import backup carries no unverified marker (YAN-1249)", async () => {
    const prior = new Set(preImportDirs());
    await dbApi.importDb(legacyPayload());
    const [backupDir] = preImportDirs().filter((d) => !prior.has(d));
    expect(fs.readdirSync(backupDir)).toEqual(["data.sqlite"]);
  });

  it("the next import sweeps a crash-left unverified pre-import dir and keeps verified ones (YAN-1249)", async () => {
    await dbApi.importDb(legacyPayload());
    const [verified] = preImportDirs();
    // Crash between create and verify: marker still present.
    const crashed = makeProtectedBackupDir(PRE_IMPORT_BACKUP_PREFIX);
    markBackupUnverified(crashed);
    fs.writeFileSync(path.join(crashed, "data.sqlite"), "partial");
    // A pre-marker (older build) dir without the marker is never swept.
    const older = makeProtectedBackupDir(PRE_IMPORT_BACKUP_PREFIX);
    fs.writeFileSync(path.join(older, "data.sqlite"), "older");

    const prior = new Set(preImportDirs());
    await dbApi.importDb(legacyPayload());
    const dirs = preImportDirs();
    expect(dirs).not.toContain(crashed);
    expect(dirs).toContain(verified);
    expect(dirs).toContain(older);
    expect(dirs.filter((d) => !prior.has(d))).toHaveLength(1); // this import's new backup
    for (const d of dirs) expect(fs.existsSync(path.join(d, UNVERIFIED_BACKUP_MARKER))).toBe(false);
  });

  it("pruneOldBackups keeps pre-import copies past 3 ordinary backups", async () => {
    await dbApi.importDb(legacyPayload());
    const backupDir = preImportDirs()[0];
    // Make the pre-import copy the OLDEST entry, then stack 4 ordinary dirs.
    const past = new Date(Date.now() - 10_000);
    fs.utimesSync(backupDir, past, past);
    const ordinary = [1, 2, 3, 4].map((i) => {
      const dir = makeBackupDir(`schema-0-to-9-${i}`);
      const at = new Date(Date.now() - 5000 + i * 1000);
      fs.utimesSync(dir, at, at);
      return dir;
    });
    pruneOldBackups();
    expect(fs.existsSync(backupDir)).toBe(true);
    expect(fs.existsSync(ordinary[0])).toBe(false); // oldest ordinary pruned
    expect(ordinary.slice(1).every((d) => fs.existsSync(d))).toBe(true);
  });
});

describe("pre-import backup (hashed instance)", () => {
  beforeEach(seedHashedInstance);

  it("backs up the hashed state before a v2 import; restore stays functional", async () => {
    const snapshot = await dbApi.exportDb();
    const { backupDir, result } = await importAndCapture(snapshot, { masterKey: MASTER });
    expect(result.formatVersion).toBe(2);

    // Backup captured the pre-import hashed rows (before the wipe above).
    const ro = await openRo(path.join(backupDir, "data.sqlite"));
    try {
      expect(ro.prepare("SELECT id FROM apiKeys").get()).toEqual({ id: "hk-live" });
      expect(ro.prepare("SELECT value FROM _meta WHERE key = 'apiKeysHashKid'").get().value).toBe(
        KID,
      );
    } finally {
      ro.close();
    }

    // Live DB restored by the import and still verifiable under the root.
    expect(one(`SELECT keyHash FROM apiKeys WHERE id = 'hk-live'`).keyHash).toBe(digest(RAW_H));
    const { getEligibleApiKeySync } = await import("@/lib/db/repos/apiKeysRepo.js");
    expect(
      getEligibleApiKeySync(db, "hk-live", { keyHash: digest(RAW_H), now: NOW }),
    ).toMatchObject({ id: "hk-live" });
  });

  it("wrong master fails root proof before any backup is created", async () => {
    const before = tableDump();
    await expect(dbApi.importDb(legacyPayload(), { masterKey: OTHER_MASTER })).rejects.toThrow(
      expect.objectContaining({ code: "TRANSFER_ROOT_MISMATCH" }),
    );
    expect(preImportDirs()).toEqual([]);
    expect(tableDump()).toBe(before);
  });
});
// ─── YAN-365 (task 2.4, T lane): encrypted instance backup/import (C4) ───────
// Authored red in B2; O turns green in B5. An import rejected by preflight
// (wrong root, plaintext legacy payload, malformed v3 graph) must create NO
// pre-import backup dir and mutate nothing; a successful v3 restore backs up
// the encrypted pre-import state (ciphertext, never decrypted).
// YAN-1913: a legacy import replaces apiKeys but never wipes budgets; key
// budgets whose key is gone are pruned in the same transaction.
describe("legacy import prunes orphaned key budgets", () => {
  let ws;
  beforeEach(async () => {
    seedLegacyInstance();
    db.run(`DELETE FROM budgets`);
    db.run(`DELETE FROM auditEvents WHERE action = 'budget.delete'`);
    db.run(`DELETE FROM workspaces`);
    db.run(`DELETE FROM _meta WHERE key IN ('defaultWorkspaceId', 'pendingDefaultWorkspaceId')`);
    const { ensurePendingDefaultWorkspaceUnscoped } = await import("@/lib/db/repos/ownership.js");
    ws = db.transaction(() => ensurePendingDefaultWorkspaceUnscoped(db));
    for (const [id, scopeType, scopeId] of [
      ["b-ws", "workspace", ws],
      ["b-live", "key", "legacy-live"],
      ["b-new", "key", "legacy-new"],
    ]) {
      db.run(
        `INSERT INTO budgets(id, workspaceId, scopeType, scopeId, window, limitRequests, createdAt) VALUES(?, ?, ?, ?, 'day', 5, ?)`,
        [id, ws, scopeType, scopeId, NOW],
      );
    }
    db.run(
      `INSERT INTO budgetNotices(budgetId, kind, windowStart, signature, notifiedAt) VALUES('b-live', 'soft', ?, 'sig', ?)`,
      [NOW, NOW],
    );
  });

  it("removes the budget of the replaced key; keeps workspace and surviving key budgets", async () => {
    await dbApi.importDb(legacyPayload());
    expect(db.all(`SELECT id FROM budgets ORDER BY id`).map((r) => r.id)).toEqual([
      "b-new",
      "b-ws",
    ]);
    expect(one(`SELECT COUNT(*) AS c FROM budgetNotices WHERE budgetId = 'b-live'`).c).toBe(0);
    expect(one(`SELECT id FROM workspaces`).id).toBe(ws);
    const audit = one(
      `SELECT before, after FROM auditEvents WHERE action = 'budget.delete' AND targetId = 'b-live'`,
    );
    expect(JSON.parse(audit.after)).toEqual({
      reason: "target_missing_at_import",
      scopeType: "key",
    });
    expect(JSON.parse(audit.before)).toMatchObject({ scopeType: "key", scopeId: "legacy-live" });
  });

  it("removes a grant budget whose grant the connection wipe cascaded away", async () => {
    db.run(
      `INSERT INTO connectionGrants(id, connectionId, workspaceId, createdAt) VALUES('grant-live', 'conn-live', ?, ?)`,
      [ws, Date.parse(NOW)],
    );
    db.run(
      `INSERT INTO budgets(id, workspaceId, scopeType, scopeId, window, limitRequests, createdAt) VALUES('b-grant', ?, 'grant', 'grant-live', 'day', 5, ?)`,
      [ws, NOW],
    );
    await dbApi.importDb(legacyPayload());
    expect(one(`SELECT COUNT(*) AS c FROM connectionGrants`).c).toBe(0);
    expect(one(`SELECT COUNT(*) AS c FROM budgets WHERE id = 'b-grant'`).c).toBe(0);
    const audit = one(
      `SELECT after FROM auditEvents WHERE action = 'budget.delete' AND targetId = 'b-grant'`,
    );
    expect(JSON.parse(audit.after)).toEqual({
      reason: "target_missing_at_import",
      scopeType: "grant",
    });
  });

  it("rolls the prune back with the import when its audit write fails", async () => {
    const realRun = db.run.bind(db);
    db.run = (sql, params) => {
      if (String(sql).startsWith("INSERT INTO auditEvents")) throw new Error("boom after prune");
      return realRun(sql, params);
    };
    try {
      await expect(dbApi.importDb(legacyPayload())).rejects.toThrow(/boom after prune/);
    } finally {
      db.run = realRun;
    }
    expect(db.all(`SELECT id FROM budgets ORDER BY id`).map((r) => r.id)).toEqual([
      "b-live",
      "b-new",
      "b-ws",
    ]);
    expect(one(`SELECT id FROM apiKeys`).id).toBe("legacy-live");
  });

  // YAN-1934: a pristine (legacy storage, switch off) export carries the
  // switch-off budgets; a restore onto a fresh instance recreates them on a
  // new pending Default with their ids.
  it("restores switch-off budgets from a pristine export onto a fresh instance", async () => {
    const snapshot = await dbApi.exportDb();
    expect(snapshot.formatVersion).toBeUndefined();
    expect(snapshot.offBudgets.map((b) => [b.id, b.scopeType, b.scopeId])).toEqual([
      ["b-ws", "workspace", ws],
      ["b-live", "key", "legacy-live"],
      ["b-new", "key", "legacy-new"],
    ]);
    expect(snapshot).not.toHaveProperty("budgetNotices");
    db.run(`DELETE FROM budgets`);
    db.run(`DELETE FROM workspaces`);
    db.run(`DELETE FROM _meta WHERE key = 'pendingDefaultWorkspaceId'`);
    await dbApi.importDb(structuredClone(snapshot));
    const { pendingDefaultWorkspaceIdUnscoped } = await import("@/lib/db/repos/ownership.js");
    const next = pendingDefaultWorkspaceIdUnscoped(db);
    expect(next).toEqual(expect.any(String));
    expect(next).not.toBe(ws);
    expect(
      db.all(
        `SELECT id, workspaceId, scopeType, scopeId, window, limitRequests FROM budgets ORDER BY id`,
      ),
    ).toEqual([
      {
        id: "b-live",
        workspaceId: next,
        scopeType: "key",
        scopeId: "legacy-live",
        window: "day",
        limitRequests: 5,
      },
      {
        id: "b-ws",
        workspaceId: next,
        scopeType: "workspace",
        scopeId: next,
        window: "day",
        limitRequests: 5,
      },
    ]);
    // b-new targets a key the snapshot does not carry: pruned as before.
    expect(one(`SELECT COUNT(*) AS c FROM budgets WHERE id = 'b-new'`).c).toBe(0);
  });

  it("keeps live budgets and their claims when the snapshot keeps their ids", async () => {
    const snapshot = await dbApi.exportDb();
    db.run(
      `INSERT INTO users(id, email, username, displayName, instanceRole, status, passwordHash, sessionVersion, createdAt, updatedAt)
       VALUES('creator', 'c@x.test', 'creator', 'C', 'user', 'active', 'h', 1, ?, ?)`,
      [NOW, NOW],
    );
    try {
      db.run(
        `UPDATE budgets SET limitRequests = 9, createdByUserId = 'creator' WHERE id = 'b-live'`,
      );
      const claims = db.all(`SELECT * FROM budgetNotices`);
      await dbApi.importDb(structuredClone(snapshot));
      // Updated in place (claims kept): limits and creator come from the backup.
      expect(one(`SELECT limitRequests, createdByUserId FROM budgets WHERE id = 'b-live'`)).toEqual(
        { limitRequests: 5, createdByUserId: null },
      );
      expect(db.all(`SELECT * FROM budgetNotices`)).toEqual(claims);
    } finally {
      db.run(`DELETE FROM users WHERE id = 'creator'`);
    }
  });

  it("an older payload without offBudgets keeps live budgets; [] clears them", async () => {
    await dbApi.importDb({ ...legacyPayload(), apiKeys: [] });
    expect(db.all(`SELECT id FROM budgets ORDER BY id`).map((r) => r.id)).toEqual(["b-ws"]);
    await dbApi.importDb({ ...legacyPayload(), offBudgets: [] });
    expect(db.all(`SELECT id FROM budgets`)).toEqual([]);
    const audit = one(
      `SELECT after FROM auditEvents WHERE action = 'budget.delete' AND targetId = 'b-ws'`,
    );
    expect(JSON.parse(audit.after)).toEqual({ reason: "not_in_backup", scopeType: "workspace" });
  });

  it("rejects invalid offBudgets before any backup or mutation", async () => {
    const before = tableDump();
    const budgets = db.all(`SELECT * FROM budgets ORDER BY id`);
    const backups = preImportDirs().length;
    const bad = {
      id: "b-bad",
      workspaceId: ws,
      scopeType: "membership",
      scopeId: `${ws}:u`,
      window: "day",
      limitRequests: 1,
      createdAt: NOW,
    };
    await expect(dbApi.importDb({ ...legacyPayload(), offBudgets: [bad] })).rejects.toMatchObject({
      code: "TRANSFER_STATE_INVALID",
    });
    expect(tableDump()).toBe(before);
    expect(db.all(`SELECT * FROM budgets ORDER BY id`)).toEqual(budgets);
    expect(preImportDirs()).toHaveLength(backups);
  });

  // A legacy snapshot never applies a budgets section, so one carrying both
  // it and offBudgets fails closed instead of silently dropping offBudgets.
  it("rejects a legacy snapshot carrying both offBudgets and a budgets section", async () => {
    const snapshot = await dbApi.exportDb();
    db.run(`UPDATE budgets SET limitRequests = 9 WHERE id = 'b-ws'`);
    const budgets = db.all(`SELECT * FROM budgets ORDER BY id`);
    const before = tableDump();
    const backups = preImportDirs().length;
    await expect(dbApi.importDb({ ...snapshot, budgets: [] })).rejects.toMatchObject({
      code: "TRANSFER_FORMAT_INVALID",
    });
    expect(tableDump()).toBe(before);
    expect(db.all(`SELECT * FROM budgets ORDER BY id`)).toEqual(budgets);
    expect(preImportDirs()).toHaveLength(backups);
  });
});

describe("pre-import backup (encrypted instance, YAN-365)", () => {
  const loadActivate = () => import("../../src/lib/db/activateCredentialEncryption.js");
  const SENT = "sk-sent-import-3701";

  async function encryptedInstance() {
    // Instance isolation: any leftover credential marker/DEK rows from an
    // earlier encrypted test would turn the plaintext seed into an
    // established-storage violation before activation runs.
    db.exec(`DELETE FROM workspaceKeys; DELETE FROM _meta WHERE key IN
      ('credentialsEncryptedVersion','credentialsKekKid','apiKeyHashKeyWrapped','credentialsCleanupPending','credentialsPendingRotation')`);
    seedHashedInstance();
    db.run(`DELETE FROM providerConnections`);
    db.run(
      `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt, workspaceId, createdByUserId)
       VALUES('conn-1', 'openai', 'api_key', 'Main', NULL, 1, 1, ?, ?, ?, ?, 'owner')`,
      [JSON.stringify({ accessToken: SENT }), NOW, NOW, WS],
    );
    const { activateCredentialEncryption } = await loadActivate();
    await activateCredentialEncryption(db, {
      enabled: true,
      beforeServing: true,
      root: { kid: KID, key: MASTER },
    });
  }

  it("wrong-root v3 import creates no pre-import backup and mutates nothing", async () => {
    await encryptedInstance();
    const snapshot = await dbApi.exportDb();
    const before = tableDump();
    await expect(
      dbApi.importDb(structuredClone(snapshot), { masterKey: OTHER_MASTER }),
    ).rejects.toThrow(expect.objectContaining({ code: "TRANSFER_ROOT_MISMATCH" }));
    expect(preImportDirs()).toEqual([]);
    expect(tableDump()).toBe(before);
  });

  it("legacy JSON import onto an encrypted instance rejects before backup/wipe", async () => {
    await encryptedInstance();
    const before = tableDump();
    await expect(dbApi.importDb(legacyPayload(), { masterKey: MASTER })).rejects.toThrow(
      expect.objectContaining({ code: expect.stringMatching(/^TRANSFER_/) }),
    );
    expect(preImportDirs()).toEqual([]);
    expect(tableDump()).toBe(before);
  });

  it("successful v3 restore backs up the live encrypted state as ciphertext (no plaintext in backup)", async () => {
    await encryptedInstance();
    const snapshot = await dbApi.exportDb();
    const { backupDir } = await importAndCapture(structuredClone(snapshot), { masterKey: MASTER });
    const file = path.join(backupDir, "data.sqlite");
    expect(fs.statSync(backupDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const ro = await openRo(file);
    try {
      const row = ro.prepare("SELECT data FROM providerConnections WHERE id = 'conn-1'").get();
      expect(row.data).not.toContain(SENT);
      expect(ro.prepare("SELECT COUNT(*) AS c FROM workspaceKeys").get().c).toBeGreaterThan(0);
    } finally {
      ro.close();
    }
  });
});
