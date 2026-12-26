import { extractCodexAccountInfo } from "@/lib/oauth/providers";
import { computeExpiresAt } from "open-sse/services/tokenLifetime.js";
import { bulkImportAccounts } from "@/lib/oauth/bulkImport";

function normalizeItem(raw) {
  // Strip server-controlled fields
  const {
    id: _id,
    provider: _provider,
    authType: _authType,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...item
  } = raw;

  if (!item.accessToken || typeof item.accessToken !== "string") {
    throw new Error("Missing accessToken");
  }

  // Backfill missing identity fields from JWT claims
  const psd = item.providerSpecificData || {};
  const needsEmail = !item.email;
  const needsAccountId = !psd.chatgptAccountId;
  const needsPlanType = !psd.chatgptPlanType;

  if (needsEmail || needsAccountId || needsPlanType) {
    const info = extractCodexAccountInfo(item.idToken || item.accessToken) || {};
    if (needsEmail && info.email) item.email = info.email;
    if (needsAccountId && info.chatgptAccountId) {
      psd.chatgptAccountId = info.chatgptAccountId;
    }
    if (needsPlanType && info.chatgptPlanType) {
      psd.chatgptPlanType = info.chatgptPlanType;
    }
  }
  if (Object.keys(psd).length > 0) {
    item.providerSpecificData = psd;
  }

  // YAN-1033: expiresAt = earliest of the given expiresAt, now + expiresIn and the
  // access token's JWT exp (a caller-supplied value can overstate the lifetime).
  const expiresAt = computeExpiresAt({
    expiresIn: typeof item.expiresIn === "number" ? item.expiresIn : undefined,
    expiresAt: item.expiresAt,
    accessToken: item.accessToken,
  });
  if (expiresAt) item.expiresAt = expiresAt;

  // Defaults aligned with OAuth-completed flow
  if (item.isActive === undefined) item.isActive = true;
  if (!item.lastRefreshAt) item.lastRefreshAt = new Date().toISOString();

  return item;
}

/**
 * POST /api/oauth/codex/bulk-import
 * Bulk import multiple codex (OAuth) account JSON objects in one call.
 * Body and response shapes: see `bulkImportAccounts`.
 *
 * Each item must contain at least `accessToken`. Missing email / chatgpt
 * account info is best-effort backfilled from the JWT (idToken or accessToken).
 */
export async function POST(request) {
  return bulkImportAccounts(request, { provider: "codex", normalizeItem });
}
