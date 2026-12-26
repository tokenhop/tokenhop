import { NextResponse } from "next/server";
import { deleteApiKeyUnscoped, getApiKeyById, updateApiKey } from "@/lib/db/index.js";
import { validateKeyName } from "@/app/(dashboard)/dashboard/endpoint/endpointLogic";

import { readApiKeyStorageState } from "@/lib/db/apiKeyState";
import { getAdapter } from "@/lib/db/driver";
import { getClientIp } from "@/lib/auth/loginLimiter";
import { fail, legacyUnavailable, managementScope, NO_STORE } from "../_scope.js";

// GET /api/keys/[id] - Get single key
export async function GET(request, { params }) {
  let hashed = false;
  try {
    const { id } = await params;
    hashed = readApiKeyStorageState(await getAdapter()).storage === "hashed";
    if (hashed) {
      const scope = await managementScope(request);
      if (scope.error)
        return NextResponse.json(
          { error: scope.error },
          { status: scope.status, headers: NO_STORE },
        );
      const { getApiKey } = await import("@/lib/users/apiKeyManagement");
      const key = await getApiKey(scope.ctx, scope.workspaceId, id);
      return NextResponse.json({ key, storage: "hashed" }, { headers: NO_STORE });
    }
    const blocked = await legacyUnavailable();
    if (blocked) return blocked;
    const key = await getApiKeyById(id);
    if (!key) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }
    return NextResponse.json({ key });
  } catch (error) {
    return fail(error, "Failed to fetch key", hashed);
  }
}

// PUT /api/keys/[id] - Update key
export async function PUT(request, { params }) {
  let hashed = false;
  try {
    const { id } = await params;
    hashed = readApiKeyStorageState(await getAdapter()).storage === "hashed";
    if (hashed) {
      const scope = await managementScope(request);
      if (scope.error)
        return NextResponse.json(
          { error: scope.error },
          { status: scope.status, headers: NO_STORE },
        );
      const { updateApiKey } = await import("@/lib/users/apiKeyManagement");
      let body;
      try {
        body = await request.json();
      } catch {
        return NextResponse.json({ error: "Bad request" }, { status: 400, headers: NO_STORE });
      }
      if (!body || typeof body !== "object" || Array.isArray(body))
        return NextResponse.json({ error: "Bad request" }, { status: 400, headers: NO_STORE });
      if (body.name !== undefined) {
        const nameError = validateKeyName(body.name);
        if (nameError)
          return NextResponse.json({ error: nameError }, { status: 400, headers: NO_STORE });
        body.name = body.name.trim();
      }
      const key = await updateApiKey(scope.ctx, scope.workspaceId, id, body);
      return NextResponse.json({ key, storage: "hashed" }, { headers: NO_STORE });
    }
    const blocked = await legacyUnavailable();
    if (blocked) return blocked;
    const body = await request.json();
    const { isActive, name } = body;

    const existing = await getApiKeyById(id);
    if (!existing) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    const updateData = {};
    if (isActive !== undefined) updateData.isActive = isActive;
    if (name !== undefined) {
      const nameError = validateKeyName(name);
      if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });
      updateData.name = name.trim();
    }

    const updated = await updateApiKey(id, updateData);

    return NextResponse.json({ key: updated });
  } catch (error) {
    return fail(error, "Failed to update key", hashed);
  }
}

// DELETE /api/keys/[id] - Delete API key
export async function DELETE(request, { params }) {
  let hashed = false;
  try {
    const { id } = await params;
    hashed = readApiKeyStorageState(await getAdapter()).storage === "hashed";
    if (hashed) {
      const scope = await managementScope(request);
      if (scope.error)
        return NextResponse.json(
          { error: scope.error },
          { status: scope.status, headers: NO_STORE },
        );
      const { revokeApiKey } = await import("@/lib/users/apiKeyManagement");
      const key = await revokeApiKey(scope.ctx, scope.workspaceId, id);
      return NextResponse.json({ key, storage: "hashed" }, { headers: NO_STORE });
    }
    const blocked = await legacyUnavailable();
    if (blocked) return blocked;

    // Audit actor of the key's removed budgets: the pristine admin's user
    // (owner/admin session, as budget writes record), else the system (no
    // user: legacy session, login off, CLI). Audit only; auth is unchanged.
    const { pristineAdminPrincipal } = await import("@/lib/users/session");
    const principal = await pristineAdminPrincipal(request);
    const deleted = await deleteApiKeyUnscoped(id, {
      actor: {
        principal: principal?.userId ? { userId: principal.userId, via: principal.via } : null,
        ip: getClientIp(request),
      },
    });
    if (!deleted) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    return NextResponse.json({ message: "Key deleted successfully" });
  } catch (error) {
    return fail(error, "Failed to delete key", hashed);
  }
}
