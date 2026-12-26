import { NextResponse } from "next/server";
import { createIn, oauthScope } from "@/lib/oauth/scope";
import { decodeXaiIdTokenEmail, extractEmailFromAccessToken } from "@/lib/oauth/providerHelpers";
import { computeExpiresAt } from "open-sse/services/tokenLifetime.js";

/**
 * POST /api/oauth/grok-cli/bulk-import
 * Bulk import multiple Grok CLI (OAuth/Device) account JSON objects in one call.
 *
 * Body accepts any of:
 *   - Array:    [{...}, {...}]
 *   - Single:   {...}
 *   - Wrapped:  { accounts: [{...}, ...] }
 *
 * Each item accepts snake_case or camelCase:
 *   access_token / accessToken
 *   refresh_token / refreshToken
 *   id_token / idToken
 *   email
 *   expires_in / expiresIn / expires_at / expiresAt
 */
export async function POST(request) {
  // YAN-366: scoped create (personal default); switch off keeps unscoped.
  const scope = await oauthScope(request);
  if (scope instanceof Response) return scope;

  let body;
  try {
    body = await request.json();
  } catch (err) {
    return NextResponse.json({ error: `Invalid JSON body: ${err.message}` }, { status: 400 });
  }

  let accounts;
  if (Array.isArray(body)) {
    accounts = body;
  } else if (body && typeof body === "object" && Array.isArray(body.accounts)) {
    accounts = body.accounts;
  } else if (body && typeof body === "object") {
    accounts = [body];
  } else {
    accounts = null;
  }

  if (!Array.isArray(accounts) || accounts.length === 0) {
    return NextResponse.json({ error: "No accounts provided" }, { status: 400 });
  }

  const results = [];
  let success = 0;
  let failed = 0;

  for (let i = 0; i < accounts.length; i++) {
    const raw = accounts[i];
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("Item is not an object");
      }

      const accessToken = raw.access_token || raw.accessToken;
      const refreshToken = raw.refresh_token || raw.refreshToken || null;
      const idToken = raw.id_token || raw.idToken || null;
      let email = raw.email || null;

      if (!accessToken || typeof accessToken !== "string") {
        throw new Error("Missing access_token / accessToken");
      }

      if (!email) {
        email = decodeXaiIdTokenEmail(idToken) || extractEmailFromAccessToken(accessToken) || null;
      }

      // YAN-3730: earliest of the caller's expiry and the access token's JWT exp, so an
      // overstated expiry can't make the connection skip proactive refresh.
      const expiresAt = computeExpiresAt({
        expiresIn: raw.expires_in || raw.expiresIn,
        expiresAt: raw.expires_at || raw.expiresAt,
        accessToken,
      });

      const psd = {
        authMethod: "device_code",
        ...(idToken ? { idToken } : {}),
        ...(email ? { email } : {}),
        ...(raw.providerSpecificData || {}),
      };

      const created = await createIn(scope, {
        provider: "grok-cli",
        authType: "oauth",
        accessToken,
        refreshToken,
        expiresAt,
        email,
        displayName: raw.displayName || raw.name || undefined,
        providerSpecificData: psd,
        testStatus: "active",
      });

      success++;
      results.push({ index: i, ok: true, id: created.id, email: created.email });
    } catch (err) {
      failed++;
      results.push({ index: i, ok: false, error: err.message });
    }
  }

  return NextResponse.json({
    total: accounts.length,
    success,
    failed,
    results,
  });
}
