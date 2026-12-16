import { NextResponse } from "next/server";
import {
  stopZedProxy,
  stopXaiProxy,
  stopCodexProxy,
  stopXiaomiMimoProxy,
  clearZedSessionsFor,
  clearXaiSessionsFor,
  clearCodexSessionsFor,
  clearXiaomiMimoSessionsFor,
  otherOwnerActive,
} from "@/lib/oauth/utils/server";
import { forgetBinding } from "@/lib/oauth/pendingBinding";
import { oauthScope } from "@/lib/oauth/scope";

// Resolved lazily so partial module mocks (xiaomi-mimo tests) stay valid.
// The instance owner also clears unbound pending flows: those were started before
// the multi-user switch flipped, by the single user the owner was then (YAN-1231).
const clearOwn = (provider, ctx) => {
  const { userId } = ctx;
  const opts = { includeUnbound: ctx.instanceRole === "owner" };
  let cleared = [];
  if (provider === "zed") cleared = clearZedSessionsFor(userId, opts);
  else if (provider === "xai") cleared = clearXaiSessionsFor(userId, opts);
  else if (provider === "codex") cleared = clearCodexSessionsFor(userId, opts);
  else if (provider === "xiaomi-mimo") cleared = clearXiaomiMimoSessionsFor(userId, opts);
  // The cleared flows are dead: drop their pending bindings too.
  for (const state of cleared ?? []) forgetBinding(state);
};

// GET /api/oauth/[provider]/stop-proxy - stop the loopback callback server
export default async function stopProxy(provider, request) {
  const supported = ["zed", "xai", "codex", "xiaomi-mimo"].includes(provider);
  if (!supported) {
    return NextResponse.json(
      { error: "Proxy only supported for codex/xai/zed/xiaomi-mimo" },
      { status: 400 },
    );
  }

  // YAN-739: the listener is shared. A caller only ever drops its OWN pending
  // flows; if another principal's live flow still needs the listener it stays
  // up (200, not an error: the caller did nothing wrong).
  const scope = await oauthScope(request);
  if (scope instanceof Response) return scope;
  if (scope) {
    clearOwn(provider, scope.ctx);
    if (otherOwnerActive(provider, scope.ctx.userId)) {
      return NextResponse.json({ success: true, listenerKept: true });
    }
  }

  if (provider === "zed") stopZedProxy();
  else if (provider === "xai") stopXaiProxy();
  else if (provider === "codex") stopCodexProxy();
  else stopXiaomiMimoProxy();
  return NextResponse.json({ success: true });
}
