import { NextResponse } from "next/server";
import { enforceRoutePolicy } from "@/dashboardGuard";
import { getSettings, importDb, exportDbToFile, importDbStream } from "@/lib/db/index.js";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { hasValidCliToken } from "@/lib/auth/cliToken";
import { audit } from "@/lib/users/audit.js";
import { getClientIp } from "@/lib/auth/loginLimiter.js";
import { isCrossSite } from "@/lib/auth/sameOrigin.js";
import { isMultiUserEnabled } from "@/lib/users/featureSwitch.js";
import { can } from "@/lib/users/principal.js";
import { getPrincipal } from "@/lib/users/session";
import { PayloadTooLarge, payloadTooLarge, readJsonBody } from "@/lib/users/userManagement.js";
import {
  WORKSPACE_IMPORT_MAX_BODY,
  boundPassphrase,
  curatedTransferFailure,
  forceAllowed,
  isPassphraseFail,
  passphraseImportLock,
  recordPassphraseFail,
  reauthActor,
  reauthErrorResponse,
  reauthPrincipal,
  transferConflictFailure,
} from "@/lib/users/databaseTransfer.js";
import {
  bindProofToData,
  bindProofToStream,
  retainProofOnFailure,
} from "@/lib/users/ssoProofRetry.js";
import { DATA_TRANSFER_PURPOSES } from "@/lib/users/ssoProofState.js";
import {
  PASSPHRASE_HEADER,
  SSO_PROOF_HEADER,
  UPLOAD_MODE_HEADER,
  instanceStreamImportCap,
  readHeaderImportAuth,
  readPasswordHeader,
  snapshotDownloadResponse,
} from "@/lib/users/snapshotUpload.js";

const NO_STORE = { "Cache-Control": "no-store" };
// YAN-1247: src/proxy.js skips this route so Next never buffers the restore
// body; each handler runs this row's edge check itself, first.
const POLICY_KEY = "/api/settings/database";
const json = (body, status = 200, headers = {}) =>
  NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } });
// Legacy buffered JSON imports land in the same 64 MiB envelope the workspace
// lane caps. The raw streamed upload uses instanceStreamImportCap() instead.
const INSTANCE_IMPORT_MAX_BODY = WORKSPACE_IMPORT_MAX_BODY;

// Snapshot errors the client may act on. Only allowlisted core-lane codes get
// a status; unknown coded errors answer a generic message (never raw internal
// diagnostics). `diff` (IMPORT_USER_MISMATCH) is metadata only, no secrets.
// Plain Errors without a code are the legacy core contract: curated messages.
const IMPORT_CODES = {
  FORBIDDEN: 403,
  PASSPHRASE_REQUIRED: 400,
  PASSPHRASE_INVALID: 400,
  TRANSFER_FORMAT_INVALID: 400,
  INVALID: 400,
  // Recoverable: the message names where to free space (no secrets).
  IMPORT_DISK_INSUFFICIENT: 507,
};
// Export failures the operator can act on (message is server-authored, no secrets).
const EXPORT_CODES = {
  EXPORT_DISK_INSUFFICIENT: 507,
  EXPORT_ROW_TOO_LARGE: 422,
  EXPORT_HEAD_TOO_LARGE: 422,
};
function exportFailure(err) {
  const code = typeof err?.code === "string" ? err.code : undefined;
  if (code && Object.hasOwn(EXPORT_CODES, code)) {
    const message =
      typeof err.message === "string" && err.message
        ? err.message.slice(0, 300)
        : "Failed to export database";
    return json({ error: message, code }, EXPORT_CODES[code]);
  }
  return json({ error: "Failed to export database" }, 500);
}
function importFailure(err, legacy) {
  const code = typeof err?.code === "string" ? err.code : undefined;
  if (code === "IMPORT_USER_MISMATCH") {
    return json(
      {
        error: "Backup users differ from this instance",
        code,
        ...(err.diff ? { diff: err.diff } : {}),
      },
      409,
    );
  }
  if (code === "TRANSFER_CONFLICT") return transferConflictFailure(err);
  if (code === "REAUTH_REQUIRED") return reauthErrorResponse(err);
  if (code === "IMPORT_PAYLOAD_TOO_LARGE") return payloadTooLarge();
  if (code === "IMPORT_JSON_INVALID") {
    return json({ error: "Invalid request", code: "invalid_request" }, 400);
  }
  const curated = curatedTransferFailure(code);
  if (curated) return curated;
  if (code && Object.hasOwn(IMPORT_CODES, code)) {
    const message =
      typeof err.message === "string" && err.message
        ? err.message.slice(0, 300)
        : "Failed to import database";
    return json({ error: message, code }, IMPORT_CODES[code]);
  }
  if (code) return json({ error: "Failed to import database" }, 400);
  // Legacy (switch off) keeps today's curated plain-Error messages; with
  // multi-user on, unknown messages are never echoed.
  const message =
    legacy && err instanceof Error && err.message
      ? err.message.slice(0, 300)
      : "Failed to import database";
  return json({ error: message }, 400);
}

/**
 * Who is asking. Switch off (no principal, not enforced): legacy auth, exactly
 * today's behavior. Switch on: an authenticated owner/admin principal; the
 * password re-auth below binds to THIS user, never the shared legacy hash.
 * @returns {Promise<{ legacy: true }|{ principal: object }|{ res: Response }>}
 */
async function authenticate(request) {
  let principal;
  try {
    principal = await getPrincipal();
  } catch (err) {
    if (err?.code === "API_KEY_STATE_INVALID") {
      return { res: json({ error: "Service unavailable" }, 503) };
    }
    principal = null;
  }
  if (!principal && !(await isMultiUserEnabled())) return { legacy: true };
  if (!principal) return { res: json({ error: "Unauthorized" }, 401) };
  if (isCrossSite(request))
    return { res: json({ error: "Forbidden", code: "forbidden_origin" }, 403) };
  // ADR-0002: owner/admin only (instance.hostOps); users and pending never.
  if (!can(principal, "instance.hostOps")) return { res: json({ error: "Forbidden" }, 403) };
  return { principal };
}

/**
 * Re-auth of the ACTING user (no CLI-token bypass once multi-user is on):
 * their password (unchanged path), or — YAN-1012 — a one-time SSO proof bound
 * to this exact instance action; exactly one of the two.
 */
async function reauth(request, principal, password, ssoProof, purpose) {
  if (ssoProof === undefined || ssoProof === null) {
    return reauthPrincipal(request, principal, password, { instanceAdmin: true });
  }
  return reauthActor(request, principal, { password, ssoProof }, { purpose, instanceAdmin: true });
}

/** Audit tag for how the acting user re-authenticated (never the proof itself). */
const reauthMethod = (auth, usedSso) =>
  auth?.legacy ? {} : { reauth: usedSso ? "sso" : "password" };

const actorOf = (principal) =>
  principal
    ? {
        userId: principal.userId,
        instanceRole: principal.instanceRole,
        owner: principal.instanceRole === "owner",
        via: principal.via,
      }
    : // Switch off: every authenticated caller is the single owner.
      { owner: true, via: "legacy" };

/**
 * YAN-351: a restore must not flip the users & teams switch before its
 * release. Plain settings only: never rewrite an encrypted/sealed blob. Used by
 * both the legacy JSON body and the raw stream (as its head transform).
 */
function stripRestoreSwitch(payload) {
  const s = payload.settings;
  if (s && typeof s === "object" && !Array.isArray(s) && !("ct" in s) && !("iv" in s)) {
    delete s.multiUserEnabled;
  }
  return payload;
}

export async function GET(request) {
  const edgeDenied = await enforceRoutePolicy(request, POLICY_KEY);
  if (edgeDenied) return edgeDenied;
  let principal = null;
  try {
    const auth = await authenticate(request);
    if (auth.res) return auth.res;
    principal = auth.principal ?? null;
    const headerPassword = readPasswordHeader(request.headers);
    if (headerPassword.invalid) {
      return json({ error: "Invalid request", code: "invalid_request" }, 400);
    }
    if (auth.legacy) {
      if (
        !(await hasValidCliToken(request)) &&
        !(await verifyDashboardPassword(headerPassword.value))
      ) {
        return json({ error: "Invalid password" }, 401);
      }
    } else {
      const denied = await reauth(
        request,
        principal,
        headerPassword.value,
        request.headers.get(SSO_PROOF_HEADER),
        DATA_TRANSFER_PURPOSES["instance.export"],
      );
      if (denied) return denied;
    }
    const passphrase = boundPassphrase(request.headers.get(PASSPHRASE_HEADER));
    if (passphrase === null) {
      return json({ error: "Invalid passphrase", code: "invalid_request" }, 400);
    }
    const usedSso = request.headers.get(SSO_PROOF_HEADER) != null;
    const handle = await exportDbToFile(passphrase === undefined ? undefined : { passphrase });
    try {
      await audit(
        { principal, ip: getClientIp(request) },
        "db.export",
        { type: "database" },
        {
          after: {
            method: passphrase === undefined ? "plain" : "passphrase",
            ...reauthMethod(auth, usedSso),
          },
        },
      );
      return snapshotDownloadResponse(handle, NO_STORE);
    } catch (err) {
      // The staged file would otherwise outlive a response that never streams.
      await handle.cleanup();
      throw err;
    }
  } catch (error) {
    console.log("Error exporting database:", error?.code || error?.message);
    await audit(
      { principal, ip: getClientIp(request) },
      "db.export",
      { type: "database" },
      { result: "failure", after: { reason: error?.code } },
    );
    return exportFailure(error);
  }
}

export async function POST(request) {
  // Before anything else, and before any body byte is read.
  const edgeDenied = await enforceRoutePolicy(request, POLICY_KEY);
  if (edgeDenied) return edgeDenied;
  let principal = null;
  let legacy = false;
  try {
    const auth = await authenticate(request);
    if (auth.res) return auth.res;
    principal = auth.principal ?? null;
    legacy = auth.legacy === true;
    // Raw upload: the body IS the snapshot file; auth/force ride in headers and
    // are fully checked BEFORE a single body byte is read.
    const raw = request.headers.get(UPLOAD_MODE_HEADER) === "raw";
    let password;
    let ssoProof;
    let rawPassphrase;
    let force;
    let payload;
    // Raw only: refuse a declared oversize body without reading anything.
    const rawMax = raw ? instanceStreamImportCap() : 0;
    const rawHeader = raw ? request.headers.get("content-length") : null;
    const rawDeclared =
      rawHeader !== null && /^\d+$/.test(rawHeader.trim()) ? Number(rawHeader) : null;
    const rawOversize = raw && rawDeclared !== null && rawDeclared > rawMax;
    if (raw) {
      const headerAuth = readHeaderImportAuth(request);
      if (headerAuth.invalid) {
        return json({ error: "Invalid request", code: "invalid_request" }, 400);
      }
      ({ password, ssoProof, passphrase: rawPassphrase, force } = headerAuth);
    } else {
      let body;
      try {
        body = await readJsonBody(request, { max: INSTANCE_IMPORT_MAX_BODY });
      } catch (err) {
        if (err instanceof PayloadTooLarge) return payloadTooLarge();
        throw err;
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        // A rejected body is still an import attempt: audit the failure event.
        await audit(
          { principal, ip: getClientIp(request) },
          "db.import",
          { type: "database" },
          { result: "failure", after: { reason: "invalid_request" } },
        );
        return json({ error: "Invalid request", code: "invalid_request" }, 400);
      }
      // ssoProof is stripped in every branch: it never reaches importDb.
      ({ password, ssoProof, passphrase: rawPassphrase, force, ...payload } = body);
    }
    const passphrase = boundPassphrase(rawPassphrase);
    if (passphrase === null || (force !== undefined && typeof force !== "boolean")) {
      return json({ error: "Invalid request", code: "invalid_request" }, 400);
    }
    if (auth.legacy) {
      if (!(await hasValidCliToken(request)) && !(await verifyDashboardPassword(password))) {
        return json({ error: "Invalid password" }, 401);
      }
      if (rawOversize) return payloadTooLarge();
    } else {
      // Predictable denials run BEFORE re-auth so they never burn a one-time
      // SSO proof. Only the instance owner may replace differing users (core re-checks).
      if (force === true && principal && !forceAllowed(principal, force)) {
        await audit(
          { principal, ip: getClientIp(request) },
          "db.import",
          { type: "database" },
          { result: "denied", after: { reason: "force_forbidden" } },
        );
        return json(
          { error: "Only the instance owner can force a restore", code: "FORBIDDEN" },
          403,
        );
      }
      // A predictable size denial must not consume a one-time SSO proof or a
      // password attempt, so it runs before the lock check and re-auth.
      if (rawOversize) return payloadTooLarge();
      const early = passphraseImportLock(request);
      if (early) return early;
      const denied = await reauth(
        request,
        principal,
        password,
        ssoProof,
        DATA_TRANSFER_PURPOSES["instance.import"],
      );
      if (denied) return denied;
    }
    // Wrong passphrases cost a scrypt unwrap each: back off per IP first
    // (legacy keeps its original order: after the password check).
    if (auth.legacy) {
      const locked = passphraseImportLock(request);
      if (locked) return locked;
    }
    const importOpts = {
      ...(passphrase === undefined ? {} : { passphrase }),
      ...(force === true ? { force: true } : {}),
      actor: actorOf(principal),
      // Audit context of rows the restore removes (orphaned budgets).
      ip: getClientIp(request),
    };
    if (raw) {
      // Authenticated: only now may the body be touched. An oversize
      // Content-Length is refused without reading anything.
      await importDbStream(bindProofToStream(request, request.body) ?? [], {
        ...importOpts,
        maxBytes: rawMax,
        ...(rawDeclared === null ? {} : { declaredBytes: rawDeclared }),
        transformHead: stripRestoreSwitch,
      });
    } else {
      bindProofToData(request, payload);
      await importDb(stripRestoreSwitch(payload), importOpts);
    }
    // A restore replaces custom models wholesale; reload their declared caps.
    await (await import("@/lib/customModelCaps")).refreshCustomModelCaps().catch(() => {});

    // Ensure proxy settings take effect immediately after a DB import.
    try {
      const settings = await getSettings();
      applyOutboundProxyEnv(settings);
    } catch (err) {
      console.warn("[Settings][DatabaseImport] Failed to re-apply outbound proxy env:", err);
    }
    // Imported combos/strategies decide quota polling (YAN-384).
    import("@/shared/services/quotaSnapshotPoller")
      .then(({ syncQuotaSnapshotPoller }) => syncQuotaSnapshotPoller())
      .catch((error) =>
        console.warn("[Settings][DatabaseImport] quota poller sync failed:", error?.message),
      );

    // YAN-367: audit the restore (actor = principal when multi-user, else null).
    await audit(
      { principal, ip: getClientIp(request) },
      "db.import",
      { type: "database" },
      {
        after: {
          method: passphrase === undefined ? "plain" : "passphrase",
          ...reauthMethod(auth, ssoProof != null),
        },
      },
    );

    return json({ success: true });
  } catch (error) {
    console.log("Error importing database:", error?.code || error?.message);
    await audit(
      { principal, ip: getClientIp(request) },
      "db.import",
      { type: "database" },
      { result: "failure", after: { reason: error?.code } },
    );
    if (isPassphraseFail(error)) recordPassphraseFail(request);
    return retainProofOnFailure(request, error, importFailure(error, legacy));
  }
}
