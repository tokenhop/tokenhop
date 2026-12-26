// YAN-3648: dashboard and gateway security headers configured in next.config.mjs.
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NEXT_CONFIG = pathToFileURL(require.resolve("../../next.config.mjs")).href;
const { getPathMatch } = require("next/dist/shared/lib/router/utils/path-match.js");
const { resolveTunnelRelayConnectSrc, appendConnectSrcToCsp } = require("../../custom-server.js");

const DEV = "phase-development-server";
const PROD = "phase-production-build";
const PROD_SERVER = "phase-production-server";

let configLoads = 0;
async function loadNextConfig(phase = PROD) {
  const { default: config } = await import(`${NEXT_CONFIG}?secHeaders=${++configLoads}`);
  return config(phase);
}

/**
 * Mirror Next.js resolve-routes.js header merging: apply matching rules in order
 * so later rules override earlier keys (same-casing keys overwrite, matching Next).
 */
function resolveHeadersForPath(rules, pathname) {
  const resolved = {};
  for (const rule of rules) {
    if (!getPathMatch(rule.source)(pathname)) continue;
    for (const { key, value } of rule.headers) {
      resolved[key] = value;
    }
  }
  return resolved;
}

function parseCsp(headerValue) {
  const directives = new Map();
  for (const part of headerValue.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...tokens] = trimmed.split(/\s+/);
    directives.set(name, tokens);
  }
  return directives;
}

const savedDevOrigins = process.env.TOKENHOP_DEV_ALLOWED_ORIGINS;
const savedTunnelWorkerUrl = process.env.TUNNEL_WORKER_URL;
afterEach(() => {
  if (savedDevOrigins === undefined) delete process.env.TOKENHOP_DEV_ALLOWED_ORIGINS;
  else process.env.TOKENHOP_DEV_ALLOWED_ORIGINS = savedDevOrigins;
  if (savedTunnelWorkerUrl === undefined) delete process.env.TUNNEL_WORKER_URL;
  else process.env.TUNNEL_WORKER_URL = savedTunnelWorkerUrl;
});

describe("security headers (next.config.mjs)", () => {
  it("applies CSP, frame-ancestors, X-Frame-Options, nosniff and referrer policy on dashboard routes", async () => {
    const config = await loadNextConfig(PROD);
    const rules = await config.headers();

    for (const pathname of ["/", "/login", "/dashboard", "/dashboard/providers", "/api/health"]) {
      const headers = resolveHeadersForPath(rules, pathname);
      expect(headers["X-Content-Type-Options"]).toBe("nosniff");
      expect(headers["X-Frame-Options"]).toBe("DENY");
      expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
      expect(headers["Strict-Transport-Security"]).toBeUndefined();
      expect(typeof headers["Content-Security-Policy"]).toBe("string");
    }
  });

  it("sets a production CSP matching loaded resources without unsafe-eval or wildcards", async () => {
    const config = await loadNextConfig(PROD);
    const rules = await config.headers();
    const { "Content-Security-Policy": csp } = resolveHeadersForPath(rules, "/dashboard");
    const directives = parseCsp(csp);

    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("frame-src")).toEqual(["'none'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("form-action")).toEqual(["'self'"]);

    // Production scripts allow Next inline scripts and scoped Monaco CDN, never unsafe-eval or wildcards.
    const scriptSrc = directives.get("script-src");
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(scriptSrc).not.toContain("*");
    expect(scriptSrc).not.toContain("https:");
    expect(scriptSrc).not.toContain("https://cdn.jsdelivr.net");
    expect(scriptSrc).not.toContain("https://cdn.jsdelivr.net/");

    // Monaco loader CDN prefix matches the installed @monaco-editor/loader config and ends with '/'.
    const loaderConfig = require("@monaco-editor/loader/lib/cjs/config/index.js");
    const expectedMonacoPrefix = `${loaderConfig.default.paths.vs}/`;
    expect(scriptSrc).toContain(expectedMonacoPrefix);
    expect(directives.get("style-src")).toContain(expectedMonacoPrefix);
    expect(directives.get("font-src")).toContain(expectedMonacoPrefix);
    expect(directives.get("worker-src")).toEqual(["'self'", "blob:"]);

    // Images/media allow data:, blob:, https: for playground previews and MCP marketplace icons.
    expect(directives.get("img-src")).toEqual(["'self'", "data:", "blob:", "https:"]);
    expect(directives.get("media-src")).toEqual(["'self'", "data:", "blob:", "https:"]);

    // connect-src covers same-origin, TTS data: fetch, changelog, Monaco, and tunnel/Tailscale health probes.
    const connectSrc = directives.get("connect-src");
    expect(connectSrc).toContain("'self'");
    expect(connectSrc).toContain("data:");
    expect(connectSrc).toContain("blob:");
    expect(connectSrc).toContain("https://raw.githubusercontent.com/tokenhop/tokenhop/");
    expect(connectSrc).toContain(expectedMonacoPrefix);
    expect(connectSrc).toContain("https://*.trycloudflare.com");
    expect(connectSrc).toContain("https://*.ts.net");
    expect(connectSrc).not.toContain("ws:");
    expect(connectSrc).not.toContain("wss:");
    expect(connectSrc).not.toContain("https:");
  });

  it("relaxes only script-src (unsafe-eval) and connect-src (ws:/wss:) for Next dev server", async () => {
    process.env.TOKENHOP_DEV_ALLOWED_ORIGINS = "localhost";
    const config = await loadNextConfig(DEV);
    const rules = await config.headers();
    const { "Content-Security-Policy": csp } = resolveHeadersForPath(rules, "/dashboard");
    const directives = parseCsp(csp);

    expect(directives.get("script-src")).toContain("'unsafe-eval'");
    expect(directives.get("connect-src")).toContain("ws:");
    expect(directives.get("connect-src")).toContain("wss:");
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
  });

  it("preserves Referrer-Policy: no-referrer on OAuth, SSO, reauth, and invitation routes", async () => {
    const config = await loadNextConfig(PROD);
    const rules = await config.headers();

    const noReferrerPaths = [
      "/api/auth/oidc/start",
      "/api/auth/oidc/callback",
      "/api/auth/saml/start",
      "/api/auth/saml/acs",
      "/api/auth/sso/preview",
      "/api/oauth/claude/authorize",
      "/api/invitations/accept",
      "/api/workspaces/ws-123/invitations",
      "/api/workspaces/ws-123/invitations/inv-456",
      "/api/workspaces/ws-123/reauth",
      "/api/me/reauth",
      "/api/users/ownership-transfer/sso",
      "/callback",
      "/invite",
    ];

    for (const pathname of noReferrerPaths) {
      const headers = resolveHeadersForPath(rules, pathname);
      expect(headers["Referrer-Policy"], pathname).toBe("no-referrer");
      expect(headers["X-Content-Type-Options"], pathname).toBe("nosniff");
      expect(headers["X-Frame-Options"], pathname).toBe("DENY");
      expect(headers["Content-Security-Policy"], pathname).toContain("frame-ancestors 'none'");
    }
  });

  it("keeps Referrer-Policy: no-referrer for every App Router route that sets it in code", async () => {
    const config = await loadNextConfig(PROD);
    const rules = await config.headers();
    const apiRoot = path.join(ROOT, "src/app/api");

    const routesWithNoReferrer = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "route.js") {
          const text = fs.readFileSync(full, "utf8");
          const setsInline = /Referrer-Policy["'\s,:]+no-referrer/i.test(text);
          const usesSsoProofHelper =
            /\b(proofJson|proofFailure|handleSsoProofCallback|beginSsoProof)\b/.test(text);
          if (setsInline || usesSsoProofHelper) {
            const rel = path.relative(path.join(ROOT, "src/app"), path.dirname(full));
            // Replace dynamic segments like [id] with a sample token for path matching.
            routesWithNoReferrer.push(`/${rel.replace(/\[[^\]]+\]/g, "sample")}`);
          }
        }
      }
    };
    walk(apiRoot);

    expect(routesWithNoReferrer.length).toBeGreaterThanOrEqual(8);
    for (const pathname of routesWithNoReferrer) {
      const headers = resolveHeadersForPath(rules, pathname);
      expect(headers["Referrer-Policy"], pathname).toBe("no-referrer");
    }
  });

  it("matches production CSP between build and server phases and uses consistent header casing", async () => {
    const buildRules = await (await loadNextConfig(PROD)).headers();
    const serverRules = await (await loadNextConfig(PROD_SERVER)).headers();
    expect(serverRules).toEqual(buildRules);

    const seenByLower = new Map();
    for (const rule of buildRules) {
      for (const { key } of rule.headers) {
        const lower = key.toLowerCase();
        if (seenByLower.has(lower)) {
          expect(key).toBe(seenByLower.get(lower));
        } else {
          seenByLower.set(lower, key);
        }
      }
    }
  });

  it("adds the opt-in TUNNEL_WORKER_URL relay wildcard to connect-src only when valid https", async () => {
    process.env.TUNNEL_WORKER_URL = "https://relay.example.com";
    const validRules = await (await loadNextConfig(PROD)).headers();
    const validCsp = parseCsp(
      resolveHeadersForPath(validRules, "/dashboard")["Content-Security-Policy"],
    );
    expect(validCsp.get("connect-src")).toContain("https://*.relay.example.com");

    for (const bad of ["http://relay.example.com", "https://relay.example.com/path", "not-a-url"]) {
      process.env.TUNNEL_WORKER_URL = bad;
      const badRules = await (await loadNextConfig(PROD)).headers();
      const badCsp = parseCsp(
        resolveHeadersForPath(badRules, "/dashboard")["Content-Security-Policy"],
      );
      expect(badCsp.get("connect-src").some((s) => s.includes("relay.example.com"))).toBe(false);
    }
  });

  it("relaxes script-src with unsafe-eval only for the proxied Headroom dashboard", async () => {
    const config = await loadNextConfig(PROD);
    const rules = await config.headers();

    const headroomHeaders = resolveHeadersForPath(rules, "/api/headroom/proxy/dashboard");
    const headroomCsp = parseCsp(headroomHeaders["Content-Security-Policy"]);
    expect(headroomCsp.get("script-src")).toContain("'self'");
    expect(headroomCsp.get("script-src")).toContain("'unsafe-inline'");
    expect(headroomCsp.get("script-src")).toContain("'unsafe-eval'");
    expect(headroomCsp.get("script-src").some((s) => s.includes("cdn.jsdelivr.net"))).toBe(false);
    expect(headroomCsp.get("frame-ancestors")).toEqual(["'none'"]);
    expect(headroomHeaders["X-Frame-Options"]).toBe("DENY");
    expect(headroomHeaders["X-Content-Type-Options"]).toBe("nosniff");

    // Other Headroom proxy subpaths and main app pages stay free of unsafe-eval in production.
    for (const pathname of ["/api/headroom/proxy/stats", "/dashboard", "/login", "/"]) {
      const csp = parseCsp(resolveHeadersForPath(rules, pathname)["Content-Security-Policy"]);
      expect(csp.get("script-src"), pathname).not.toContain("'unsafe-eval'");
    }
  });

  it("injects runtime TUNNEL_WORKER_URL relay host into CSP connect-src in custom-server.js", async () => {
    expect(resolveTunnelRelayConnectSrc({ TUNNEL_WORKER_URL: "https://relay.example.com" })).toBe(
      "https://*.relay.example.com",
    );
    expect(resolveTunnelRelayConnectSrc({ TUNNEL_WORKER_URL: "http://relay.example.com" })).toBe(
      null,
    );
    expect(resolveTunnelRelayConnectSrc({ TUNNEL_WORKER_URL: "" })).toBe(null);

    const baseCsp =
      "default-src 'self'; connect-src 'self' https://*.trycloudflare.com; frame-ancestors 'none'";
    const widened = appendConnectSrcToCsp(baseCsp, "https://*.relay.example.com");
    expect(parseCsp(widened).get("connect-src")).toEqual([
      "'self'",
      "https://*.trycloudflare.com",
      "https://*.relay.example.com",
    ]);
    // Idempotent when already present (e.g. set at both build time and runtime).
    expect(appendConnectSrcToCsp(widened, "https://*.relay.example.com")).toBe(widened);

    // End-to-end check through custom-server.js's wrapped http.createServer.
    process.env.TUNNEL_WORKER_URL = "https://runtime-relay.example.com";
    const server = http.createServer((_req, res) => {
      res.setHeader("Content-Security-Policy", baseCsp);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end("ok");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address();
      const response = await fetch(`http://127.0.0.1:${port}/dashboard`);
      const csp = parseCsp(response.headers.get("content-security-policy"));
      expect(csp.get("connect-src")).toContain("https://*.runtime-relay.example.com");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("keeps Cache-Control on /providers/* alongside security headers", async () => {
    const config = await loadNextConfig(PROD);
    const rules = await config.headers();
    const headers = resolveHeadersForPath(rules, "/providers/claude.webp");

    expect(headers["Cache-Control"]).toBe("public, max-age=86400, stale-while-revalidate=604800");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
  });
});
