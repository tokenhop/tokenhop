import { NextResponse } from "next/server";
import { createIn, oauthScope } from "@/lib/oauth/scope";

/** Array, `{ accounts: [...] }` or one object -> array; null for anything else. */
function toAccounts(body) {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== "object") return null;
  return Array.isArray(body.accounts) ? body.accounts : [body];
}

/**
 * Shared body of the `POST /api/oauth/<provider>/bulk-import` routes: creates one
 * OAuth connection per account and reports each item's outcome.
 *
 * `normalizeItem(raw)` maps one account object to connection fields and throws to
 * fail that item only. It must derive `expiresAt` with `computeExpiresAt`: a
 * caller-supplied expiry can overstate the token's lifetime (YAN-1033, YAN-3730).
 *
 * Responds `{ total, success, failed, results: [{ index, ok, id, email } | { index, ok, error }] }`.
 * Tokens are never echoed back.
 */
export async function bulkImportAccounts(request, { provider, normalizeItem }) {
  // YAN-366: resolve once; each item lands in the caller's workspace
  // (personal default). Switch off keeps the unscoped Default landing.
  const scope = await oauthScope(request);
  if (scope instanceof Response) return scope;

  let body;
  try {
    body = await request.json();
  } catch (err) {
    return NextResponse.json({ error: `Invalid JSON body: ${err.message}` }, { status: 400 });
  }

  const accounts = toAccounts(body);
  if (!accounts?.length) {
    return NextResponse.json({ error: "No accounts provided" }, { status: 400 });
  }

  const results = [];
  // SERIAL loop — createProviderConnectionUnscoped reads max(priority) and reorders
  // inside a transaction. Parallel calls would race on priority assignment.
  for (const [index, raw] of accounts.entries()) {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("Item is not an object");
      }
      const item = normalizeItem(raw);
      if (item.testStatus === undefined) item.testStatus = "active";
      const created = await createIn(scope, { ...item, provider, authType: "oauth" });
      results.push({ index, ok: true, id: created.id, email: created.email });
    } catch (err) {
      results.push({ index, ok: false, error: err.message || "Unknown error" });
    }
  }

  const success = results.filter((r) => r.ok).length;
  return NextResponse.json({
    total: accounts.length,
    success,
    failed: accounts.length - success,
    results,
  });
}
