// Shared by the key collection and [id] routes: caller scope and error responses.
import { NextResponse } from "next/server";
import { isUserSecurityEnforced } from "@/lib/users/securityState";

export const NO_STORE = { "Cache-Control": "no-store" };

// Legacy rows are global (no tenancy columns): once user security is enforced
// they must not be served, so fail closed rather than expose or mutate them.
export const legacyUnavailable = async () =>
  (await isUserSecurityEnforced())
    ? NextResponse.json({ error: "Key storage unavailable" }, { status: 503, headers: NO_STORE })
    : null;

export async function managementScope(request) {
  // Bearers never authorize dashboard management, including alongside a cookie.
  // The CLI token is not rejected here: resolvePrincipal validates it through
  // the shared peer policy (loopback once a second user exists).
  if (request.headers.get("authorization")) return { status: 403, error: "Forbidden" };
  const { resolvePrincipal } = await import("@/lib/users/session");
  const ctx = await resolvePrincipal(request);
  if (!ctx) return { status: 401, error: "Unauthorized" };
  if (!["session", "cli"].includes(ctx.via) || ctx.apiKeyId != null)
    return { status: 403, error: "Forbidden" };
  const workspaceId = new URL(request.url).searchParams.get("workspaceId");
  if (!workspaceId || !workspaceId.trim()) return { status: 400, error: "workspaceId is required" };
  return { ctx, workspaceId };
}

export function fail(error, legacyMessage, hashed) {
  const status = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID: 400, API_KEY_STATE_INVALID: 503 }[
    error?.code
  ];
  if (status || hashed) {
    return NextResponse.json(
      {
        error: status
          ? {
              404: "Not found",
              403: "Forbidden",
              400: "Bad request",
              503: "Key storage unavailable",
            }[status]
          : "Failed to process request",
        // YAN-1099: only allow-listed reasons leave the server.
        ...(status === 404 && error?.reason === "target_not_member"
          ? { code: "target_not_member" }
          : {}),
      },
      { status: status ?? 500, headers: NO_STORE },
    );
  }
  console.log(legacyMessage);
  return NextResponse.json({ error: legacyMessage }, { status: 500 });
}
