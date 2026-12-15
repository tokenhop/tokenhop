import { proxy as dashboardProxy } from "./dashboardGuard";

export default async function proxy(request) {
  return dashboardProxy(request);
}

// YAN-1247: /api/settings/database is skipped. A proxied request has its body
// buffered by Next (up to proxyClientMaxBodySize, silently truncated above it),
// which would cap and hold in memory the streamed instance restore. The route
// runs the same routePolicy check itself (enforceRoutePolicy) before it reads
// any body byte. Any other path, including near misses, still goes through.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|api/settings/database/?$).*)"],
};
