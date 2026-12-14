// Workspace settings overrides (YAN-362). Switch off: 404 (requireMultiUser).
// Non-member workspace id: 404 (`memberWorkspaceId` throws NOT_FOUND).
// Member without `workspace.preferences.manage`: 403.
// DELETE ?key=<map key> (YAN-910): explicit "reset to instance defaults" for
// one per-entry map key; drops the workspace's own entries for that key.
import { NextResponse } from "next/server";
import { requireMultiUser } from "@/lib/users/featureSwitch.js";
import { getPrincipal } from "@/lib/users/session.js";
import { can } from "@/lib/users/principal.js";
import {
  MAP_KEYS,
  WORKSPACE_KEYS,
  classifyKey,
  mergeWorkspaceLayer,
  pickKeys,
} from "@/lib/settings/settingsScope.js";
import { getEffectivePreferences, getSettings } from "@/lib/db/index.js";
import {
  clearWorkspaceMapKey,
  getWorkspaceSettings,
  resolveWorkspaceComboId,
  updateWorkspaceComboStrategies,
  updateWorkspaceSettings,
} from "@/lib/db/repos/workspaceSettingsRepo.js";
import { isPlainObject, validateSettingsBody } from "@/app/api/settings/validateSettings.js";
import {
  applyComboStrategyPatch,
  isValidComboName,
} from "@/app/api/settings/comboStrategyPatch.js";
import { runSettingsSideEffects } from "@/app/api/settings/settingsSideEffects.js";
import { touchesRoutingState } from "@/app/api/settings/routingResetPlan.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

function toError(error) {
  if (error?.code === "NOT_FOUND" || error?.code === "MEMBER_ONLY") {
    return json({ error: "Workspace not found" }, 404);
  }
  throw error;
}

function splitKeyError(body) {
  for (const key of Object.keys(body)) {
    if (key === "comboStrategyPatch") return "";
    const scope = classifyKey(key);
    if (scope !== "workspace") return `Unknown setting: ${key}`;
  }
  return "";
}

// validateSettingsBody already runs the combo-strategy validator.
const validatePatch = (body) => validateSettingsBody(pickKeys(body, WORKSPACE_KEYS));

export async function GET(_request, { params }) {
  try {
    const hidden = await requireMultiUser();
    if (hidden) return hidden;
    const ctx = await getPrincipal();
    if (!ctx) return json({ error: "Unauthorized" }, 401);
    const { id } = await params;
    let row;
    try {
      row = await getWorkspaceSettings(ctx, id);
    } catch (error) {
      return toError(error);
    }
    if (!can(ctx, "workspace.connections.use", { workspaceId: row.workspaceId })) {
      return json({ error: "Workspace not found" }, 404);
    }
    // YAN-371 (D12): effective instance ⊕ workspace values (workspace keys
    // only), so members who can't read /api/settings (403) still get defaults.
    const effective = await getEffectivePreferences({
      userId: ctx.userId,
      activeWorkspaceId: row.workspaceId,
    });
    return json({
      data: pickKeys(row.data, WORKSPACE_KEYS),
      effective: pickKeys(effective, WORKSPACE_KEYS),
      // YAN-770: the instance layer of the per-entry map keys, so a client can
      // tell whether clearing an entry must store an explicit neutral value
      // (to mask an inherited one) or can simply delete it. `effective`
      // already exposes these values for every entry the workspace doesn't own.
      inherited: pickKeys(await getSettings(), MAP_KEYS),
      updatedAt: row.updatedAt,
    });
  } catch (error) {
    return json({ error: error.message }, 500);
  }
}

export async function PATCH(request, { params }) {
  try {
    const hidden = await requireMultiUser();
    if (hidden) return hidden;
    const ctx = await getPrincipal();
    if (!ctx) return json({ error: "Unauthorized" }, 401);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!isPlainObject(body)) return json({ error: "Settings body must be an object" }, 400);
    if (Object.hasOwn(body, "comboStrategyPatch") && Object.keys(body).length !== 1) {
      return json({ error: "comboStrategyPatch must be the only setting" }, 400);
    }

    let wsId;
    try {
      wsId = (await getWorkspaceSettings(ctx, id)).workspaceId;
    } catch (error) {
      return toError(error);
    }
    if (!can(ctx, "workspace.preferences.manage", { workspaceId: wsId })) {
      return json({ error: "Forbidden" }, 403);
    }

    if (Object.hasOwn(body, "comboStrategyPatch")) {
      // YAN-364: workspace strategies are keyed by combo id. A name selector
      // is resolved inside THIS workspace only (never across workspaces); a
      // well-formed name that matches no combo here is the same 409 as a
      // stale id. Malformed selectors fall through to the validator's 400.
      let patchBody = body;
      const sel = body.comboStrategyPatch;
      if (sel && typeof sel === "object" && sel.id === undefined && isValidComboName(sel.name)) {
        const comboId = await resolveWorkspaceComboId(ctx, wsId, { name: sel.name });
        if (!comboId) return json({ error: "Combo not found" }, 409);
        const { name: _name, ...rest } = sel;
        patchBody = { ...body, comboStrategyPatch: { ...rest, id: comboId } };
      }
      const result = await applyComboStrategyPatch(
        patchBody,
        (transform, comboId) => updateWorkspaceComboStrategies(ctx, wsId, transform, comboId),
        { allowId: true },
      );
      if (result.response) return result.response;
      // Resets only this workspace's rotation/pins, and nothing for a cacheAffinity-only patch.
      runSettingsSideEffects(
        { comboStrategyPatch: patchBody.comboStrategyPatch },
        result.settings,
        {
          workspaceId: wsId,
          previous: result.previous,
        },
      );
      const row = await getWorkspaceSettings(ctx, wsId);
      return json({ data: pickKeys(row.data, WORKSPACE_KEYS), updatedAt: row.updatedAt });
    }

    const movedError = splitKeyError(body);
    if (movedError) return json({ error: movedError }, 400);
    const invalid = validatePatch(body);
    if (invalid) return json({ error: invalid }, 400);

    const snapshot = touchesRoutingState(body) ? {} : undefined;
    // Compare effective views: the provider UI may copy an inherited entry into
    // the owned map while changing only cacheAffinity. That is not a routing change.
    const inherited = snapshot ? await getSettings({ secretMode: "metadata" }) : {};
    const data = snapshot
      ? await updateWorkspaceSettings(ctx, wsId, body, snapshot)
      : await updateWorkspaceSettings(ctx, wsId, body);
    const previous = snapshot?.previous
      ? mergeWorkspaceLayer({ ...inherited }, snapshot.previous)
      : undefined;
    const effective = mergeWorkspaceLayer({ ...inherited }, data);
    runSettingsSideEffects(body, effective, { workspaceId: wsId, previous });
    const row = await getWorkspaceSettings(ctx, wsId);
    return json({ data: pickKeys(row.data, WORKSPACE_KEYS), updatedAt: row.updatedAt });
  } catch (error) {
    return json({ error: error.message }, 500);
  }
}

export async function DELETE(request, { params }) {
  try {
    const hidden = await requireMultiUser();
    if (hidden) return hidden;
    const ctx = await getPrincipal();
    if (!ctx) return json({ error: "Unauthorized" }, 401);
    const { id } = await params;
    const key = new URL(request.url).searchParams.get("key");
    if (!key || !MAP_KEYS.has(key)) {
      return json({ error: `Only these settings can be reset: ${[...MAP_KEYS].join(", ")}` }, 400);
    }

    let wsId;
    try {
      wsId = (await getWorkspaceSettings(ctx, id)).workspaceId;
    } catch (error) {
      return toError(error);
    }
    if (!can(ctx, "workspace.preferences.manage", { workspaceId: wsId })) {
      return json({ error: "Forbidden" }, 403);
    }

    const snapshot = {};
    const data = await clearWorkspaceMapKey(ctx, wsId, key, snapshot);
    if (Object.hasOwn(snapshot.previous, key)) {
      // Same effective-view comparison as PATCH, so routing state resets only
      // for the providers whose effective strategy actually changed.
      const inherited = await getSettings({ secretMode: "metadata" });
      const previous = mergeWorkspaceLayer({ ...inherited }, snapshot.previous);
      const effective = mergeWorkspaceLayer({ ...inherited }, data);
      runSettingsSideEffects({ [key]: effective[key] }, effective, {
        workspaceId: wsId,
        previous,
      });
    }
    const row = await getWorkspaceSettings(ctx, wsId);
    return json({ data: pickKeys(row.data, WORKSPACE_KEYS), updatedAt: row.updatedAt });
  } catch (error) {
    return json({ error: error.message }, 500);
  }
}
