// YAN-375: per-workspace import of an encrypted snapshot. Same gate as export
// (switch on, session, workspace OWNER, own-password re-auth). The snapshot is
// passed to the core lane verbatim: ciphertext is never altered here.
import { NextResponse } from "next/server";
import { audit } from "@/lib/users/audit.js";
import { getClientIp } from "@/lib/auth/loginLimiter.js";
import {
  WORKSPACE_IMPORT_MAX_BODY,
  importWorkspaceSnapshot,
  isPassphraseFail,
  passphraseImportLock,
  recordPassphraseFail,
  transferFailure,
  workspaceTransferPrelude,
} from "@/lib/users/databaseTransfer.js";
import { bindProofToData, retainProof, retainProofOnFailure } from "@/lib/users/ssoProofRetry.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(request, route) {
  const pre = await workspaceTransferPrelude(request, route, {
    allowed: ["password", "passphrase", "data", "ssoProof"],
    maxBody: WORKSPACE_IMPORT_MAX_BODY,
    requireData: true,
    action: "workspace.import",
  });
  if (pre.res) return pre.res;
  const { principal, workspaceId, body } = pre;
  try {
    bindProofToData(request, body.data);
    // Re-checked after the live reads; a lock never costs the SSO proof.
    const locked = passphraseImportLock(request);
    if (locked) return retainProof(request, locked);
    await importWorkspaceSnapshot(principal, workspaceId, body.data, {
      passphrase: body.passphrase,
      ip: getClientIp(request),
    });
    await audit(
      { principal, request, workspaceId },
      "workspace.import",
      { type: "workspace", id: workspaceId },
      { after: { reauth: body.ssoProof == null ? "password" : "sso" } },
    );
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    await audit(
      { principal, request, workspaceId },
      "workspace.import",
      { type: "workspace", id: workspaceId },
      { result: "failure", after: { reason: err?.code } },
    );
    if (isPassphraseFail(err)) recordPassphraseFail(request);
    return retainProofOnFailure(request, err, transferFailure(err));
  }
}
