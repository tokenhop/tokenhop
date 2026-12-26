import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";
import brand from "./src/shared/brand/index.cjs";

const projectRoot = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// CLI bundling needs workspace root so tracing includes hoisted node_modules (slim ~50MB).
// Docker / default uses projectRoot so server.js lands at /app/server.js (not nested).
const tracingRoot =
  process.env.NEXT_TRACING_ROOT_MODE === "workspace" ? join(projectRoot, "..") : projectRoot;
const proxyClientMaxBodySize = brand.readEnv("PROXY_CLIENT_MAX_BODY_SIZE") || "128mb";
// `next dev` only allows localhost plus the hosts in TOKENHOP_DEV_ALLOWED_ORIGINS
// (comma-separated, e.g. tailscale serve at https://<host>.ts.net); `next dev` requires it.
// Full URLs are accepted; only the hostname is kept.
const devAllowedOriginsEnv = brand.readEnv("DEV_ALLOWED_ORIGINS") || "";
const devAllowedOrigins = [
  ...new Set([
    "localhost",
    ...devAllowedOriginsEnv
      .split(",")
      .map((origin) =>
        origin
          .trim()
          .replace(/^[a-z]+:\/\//i, "")
          .replace(/[:/].*$/, ""),
      )
      .filter(Boolean),
  ]),
];

// Derive the exact Monaco CDN directory prefix from `@monaco-editor/loader` so the
// CSP stays scoped to the installed Monaco bundle (never bare cdn.jsdelivr.net) and
// drops the CDN entry automatically if Monaco is ever removed or self-hosted.
function resolveMonacoCdnPrefix() {
  try {
    const loaderConfig = require("@monaco-editor/loader/lib/cjs/config/index.js");
    const raw = loaderConfig?.default?.paths?.vs;
    if (typeof raw !== "string") return null;
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    return raw.endsWith("/") ? raw : `${raw}/`;
  } catch {
    return null;
  }
}

const monacoCdnPrefix = resolveMonacoCdnPrefix();

// Opt-in Cloudflare tunnel relay (TUNNEL_WORKER_URL): when set at build/start
// time to a bare https origin, allow browser-side /api/health probes to its
// `https://r<shortId>.<host>` subdomains (see src/lib/tunnel/cloudflare/relay.js).
function resolveTunnelRelayConnectSrc() {
  const raw = (process.env.TUNNEL_WORKER_URL || "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return `https://*.${url.host}`;
  } catch {
    return null;
  }
}

const tunnelRelayConnectSrc = resolveTunnelRelayConnectSrc();

// Routes that carry or redirect sensitive OAuth, SSO, reauth, or invitation tokens.
// Next.js applies config headers before route handlers run and skips route-handler
// headers when a key is already present on `res`, so these later rules explicitly
// override the global Referrer-Policy back to `no-referrer`.
const NO_REFERRER_SOURCES = [
  "/api/auth/oidc/:path*",
  "/api/auth/saml/:path*",
  "/api/auth/sso/:path*",
  "/api/oauth/:path*",
  "/api/invitations/:path*",
  "/api/workspaces/:id/invitations/:path*",
  "/api/workspaces/:id/reauth",
  "/api/me/reauth",
  "/api/users/ownership-transfer/sso",
  "/callback/:path*",
  "/invite/:path*",
];

function buildContentSecurityPolicy({
  isDev = false,
  allowEval = false,
  monacoPrefix = monacoCdnPrefix,
} = {}) {
  // Keep CSP matched to what the dashboard actually loads:
  // - Next.js App Router hydration scripts + layout.js no-flash scripts (`'unsafe-inline'`)
  // - Dev-only HMR/source-map eval and websocket (`'unsafe-eval'`, `ws: wss:`)
  // - Monaco editor CDN bundle + blob web workers (Translator debug page)
  // - Changelog markdown fetch (`raw.githubusercontent.com/tokenhop/tokenhop/`)
  // - Browser-side tunnel/Tailscale health probes (`*.trycloudflare.com`, `*.ts.net`, optional relay)
  // - Media playground data/blob/https images & audio (and `fetch("data:audio/...")`)
  // - MCP marketplace remote HTTPS icons
  const scriptSrc = [
    "'self'",
    "'unsafe-inline'",
    ...(isDev || allowEval ? ["'unsafe-eval'"] : []),
    ...(monacoPrefix ? [monacoPrefix] : []),
  ];
  const styleSrc = ["'self'", "'unsafe-inline'", ...(monacoPrefix ? [monacoPrefix] : [])];
  const fontSrc = ["'self'", "data:", ...(monacoPrefix ? [monacoPrefix] : [])];
  const workerSrc = monacoPrefix ? ["'self'", "blob:"] : ["'self'"];
  const connectSrc = [
    "'self'",
    "data:",
    "blob:",
    "https://raw.githubusercontent.com/tokenhop/tokenhop/",
    ...(monacoPrefix ? [monacoPrefix] : []),
    "https://*.trycloudflare.com",
    "https://*.ts.net",
    ...(tunnelRelayConnectSrc ? [tunnelRelayConnectSrc] : []),
    ...(isDev ? ["ws:", "wss:"] : []),
  ];

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    `style-src ${styleSrc.join(" ")}`,
    `font-src ${fontSrc.join(" ")}`,
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    `worker-src ${workerSrc.join(" ")}`,
    `connect-src ${connectSrc.join(" ")}`,
  ].join("; ");
}

function buildHeaderRules({ isDev = false } = {}) {
  // HSTS stays with the reverse proxy (local HTTP installs must not emit HSTS).
  return [
    {
      source: "/:path*",
      headers: [
        {
          key: "Content-Security-Policy",
          value: buildContentSecurityPolicy({ isDev }),
        },
        {
          key: "X-Frame-Options",
          value: "DENY",
        },
        {
          key: "X-Content-Type-Options",
          value: "nosniff",
        },
        {
          key: "Referrer-Policy",
          value: "strict-origin-when-cross-origin",
        },
      ],
    },
    // The proxied Headroom dashboard HTML uses Alpine.js expressions (AsyncFunction),
    // which require `'unsafe-eval'`. Scope that relaxation solely to this local-only route
    // so the main tokenhop dashboard stays free of `'unsafe-eval'` in production.
    {
      source: "/api/headroom/proxy/dashboard",
      headers: [
        {
          key: "Content-Security-Policy",
          value: buildContentSecurityPolicy({ isDev, allowEval: true, monacoPrefix: null }),
        },
      ],
    },
    ...NO_REFERRER_SOURCES.map((source) => ({
      source,
      headers: [
        {
          key: "Referrer-Policy",
          value: "no-referrer",
        },
      ],
    })),
    {
      source: "/providers/:path*",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=86400, stale-while-revalidate=604800",
        },
      ],
    },
  ];
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Stop `next dev` from rewriting AGENTS.md/CLAUDE.md with its agent-rules block.
  agentRules: false,
  // `next dev` blocks cross-origin HMR websockets unless the origin is allow-listed here.
  allowedDevOrigins: devAllowedOrigins,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  output: "standalone",
  serverExternalPackages: ["better-sqlite3", "sql.js", "node:sqlite", "bun:sqlite"],
  turbopack: {
    root: tracingRoot,
  },
  outputFileTracingRoot: tracingRoot,
  outputFileTracingIncludes: {
    // Gateway-hosted agent skills are read from disk by /skills/[...slug]; trace them into standalone.
    "/skills/[...slug]": ["./skills/**/*.md"],
    // sql.js is external and loaded dynamically (pre-import backup verifier, sql.js driver); the
    // tracer can't see its sibling WASM, so standalone would ENOENT at sql.js init.
    "/*": ["./node_modules/sql.js/dist/sql-wasm.wasm"],
  },
  outputFileTracingExcludes: {
    "*": ["./gitbook/**/*"],
  },
  images: {
    unoptimized: true,
  },
  env: {},
  experimental: {
    // #1529/#1572: LLM clients can send long context or base64 image payloads through /v1 rewrites.
    proxyClientMaxBodySize,
    // Cache fetch responses across HMR refreshes for faster dev reloads.
    serverComponentsHmrCache: true,
    // Tree-shake heavy barrel imports to cut compile + bundle size
    optimizePackageImports: ["@dnd-kit/core", "@dnd-kit/sortable", "marked"],
  },
  webpack: (config, { isServer }) => {
    // Ignore fs/path modules in browser bundle
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
      };
    }
    // Exclude non-source dirs from watcher to reduce inotify load
    config.watchOptions = {
      ...config.watchOptions,
      aggregateTimeout: 300,
      ignored:
        /[\\/](node_modules|\.git|logs|\.next|\.next-cli-build|gitbook|cli|open-sse\.old|tests|docs)[\\/]/,
    };
    return config;
  },
  async rewrites() {
    return [
      {
        source: "/v1/v1/:path*",
        destination: "/api/v1/:path*",
      },
      {
        source: "/v1/v1",
        destination: "/api/v1",
      },
      {
        source: "/codex/:path*",
        destination: "/api/v1/responses",
      },
      {
        source: "/responses",
        destination: "/api/v1/responses",
      },
      {
        source: "/infill",
        destination: "/api/v1/infill",
      },
      {
        source: "/v1beta/:path*",
        destination: "/api/v1beta/:path*",
      },
      {
        source: "/v1beta",
        destination: "/api/v1beta",
      },
      {
        source: "/v1/:path*",
        destination: "/api/v1/:path*",
      },
      // YAN-2019: CLIProxyAPI-compatible usage hub (T3 Code). Gated at the
      // edge by the hub key (src/lib/hub/hubAuth.js).
      {
        source: "/v0/management/:path*",
        destination: "/api/v0/management/:path*",
      },
      {
        source: "/v1",
        destination: "/api/v1",
      },
    ];
  },
};

export default function config(phase) {
  const isDev = phase === PHASE_DEVELOPMENT_SERVER;
  // Required for every `next dev`, so reaching it from another host can never silently
  // fall back to a dashboard with blocked HMR. Local-only dev sets it to `localhost`.
  if (isDev && !devAllowedOriginsEnv.trim()) {
    throw new Error(
      "TOKENHOP_DEV_ALLOWED_ORIGINS is not set. Set it to the hostname(s) you open the dev " +
        "dashboard from (e.g. devbox.example.ts.net), or to localhost for local-only dev.",
    );
  }
  return {
    ...nextConfig,
    async headers() {
      return buildHeaderRules({ isDev });
    },
  };
}
