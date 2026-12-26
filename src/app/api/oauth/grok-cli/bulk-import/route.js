import { decodeXaiIdTokenEmail, extractEmailFromAccessToken } from "@/lib/oauth/providerHelpers";
import { computeExpiresAt } from "open-sse/services/tokenLifetime.js";
import { bulkImportAccounts } from "@/lib/oauth/bulkImport";

function normalizeItem(raw) {
  const accessToken = raw.access_token || raw.accessToken;
  const refreshToken = raw.refresh_token || raw.refreshToken || null;
  const idToken = raw.id_token || raw.idToken || null;

  if (!accessToken || typeof accessToken !== "string") {
    throw new Error("Missing access_token / accessToken");
  }

  const email =
    raw.email || decodeXaiIdTokenEmail(idToken) || extractEmailFromAccessToken(accessToken) || null;

  return {
    accessToken,
    refreshToken,
    // YAN-3730: earliest of the caller's expiry and the access token's JWT exp, so an
    // overstated expiry can't make the connection skip proactive refresh.
    expiresAt: computeExpiresAt({
      expiresIn: raw.expires_in || raw.expiresIn,
      expiresAt: raw.expires_at || raw.expiresAt,
      accessToken,
    }),
    email,
    displayName: raw.displayName || raw.name || undefined,
    providerSpecificData: {
      authMethod: "device_code",
      ...(idToken ? { idToken } : {}),
      ...(email ? { email } : {}),
      ...(raw.providerSpecificData || {}),
    },
  };
}

/**
 * POST /api/oauth/grok-cli/bulk-import
 * Bulk import multiple Grok CLI (OAuth/Device) account JSON objects in one call.
 * Body and response shapes: see `bulkImportAccounts`.
 *
 * Each item accepts snake_case or camelCase:
 *   access_token / accessToken
 *   refresh_token / refreshToken
 *   id_token / idToken
 *   email
 *   expires_in / expiresIn / expires_at / expiresAt
 */
export async function POST(request) {
  return bulkImportAccounts(request, { provider: "grok-cli", normalizeItem });
}
