// Test-only workspace setup (YAN-3186). Production has no shared-workspace
// create path and deletes only through the guarded admin route, so tests seed
// shared workspaces with raw SQL here and delete through the same
// deleteWorkspaceSyncUnscoped the route runs.
import { randomUUID } from "node:crypto";

/**
 * Insert a shared workspace owned by `ctx.userId` into this file's isolated DB.
 * @param {{ userId: string }} ctx
 * @param {{ name: string }} opts
 * @returns {Promise<object>} the workspace row plus `role: "owner"`
 */
export async function createSharedWorkspace(ctx, { name }) {
  const db = await (await import("@/lib/db/driver.js")).getAdapter();
  const now = new Date().toISOString();
  const ws = {
    id: randomUUID(),
    name,
    kind: "shared",
    createdBy: ctx.userId,
    createdAt: now,
    updatedAt: now,
  };
  db.transaction(() => {
    db.run(
      `INSERT INTO workspaces(id, name, kind, createdBy, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
      [ws.id, ws.name, ws.kind, ws.createdBy, now, now],
    );
    db.run(
      `INSERT INTO memberships(workspaceId, userId, role, source, createdAt) VALUES(?, ?, 'owner', 'manual', ?)`,
      [ws.id, ctx.userId, now],
    );
  });
  return { ...ws, role: "owner" };
}

/**
 * Delete a workspace through the production guard (deleteWorkspaceSyncUnscoped)
 * as an existing owner/admin, then purge its cached DEK like the route does.
 * @param {object} db adapter
 * @param {string} id workspace id
 * @param {string} actorId an active owner or admin user id
 */
export async function deleteWorkspaceAsAdmin(db, id, actorId) {
  const { deleteWorkspaceSyncUnscoped } = await import("@/lib/db/repos/workspacesRepo.js");
  const { clearCredentialCache } = await import("@/lib/db/helpers/credentialStorage.js");
  const sessionVersion = db.get(`SELECT sessionVersion FROM users WHERE id = ?`, [
    actorId,
  ])?.sessionVersion;
  try {
    return db.transaction(() => deleteWorkspaceSyncUnscoped(db, id, { actorId, sessionVersion }));
  } finally {
    clearCredentialCache(db, id);
  }
}
