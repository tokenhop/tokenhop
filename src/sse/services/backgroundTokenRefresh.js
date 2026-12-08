// Background proactive OAuth token refresh — independent of inbound requests.
// Fail-open everywhere: tick errors and per-connection failures never kill the interval.

import * as log from "../utils/logger.js";
import { getRefreshLeadMs } from "open-sse/services/tokenRefresh.js";
import {
  getEffectiveRefreshLeadMs,
  getSchedulingExpiryMs,
  isProactiveRefreshThrottled,
} from "open-sse/services/oauthCredentialManager.js";
import { isLifetimeAware } from "open-sse/services/tokenLifetime.js";
import { getReauthRequired, isAccessTokenOnlyExpired } from "open-sse/services/reauthState.js";
import { isRetiredProvider } from "open-sse/config/retiredProviders.js";
import { proxyOptionsFromConfig } from "../../lib/network/proxyOptions.js";

/**
 * Refresh when expiry is within 30 minutes (or the provider on-request lead, whichever larger).
 * Lifetime-aware providers (codex) instead use the lifetime-scaled lead (YAN-1034), so a
 * 1h token is not selected on every tick.
 */
export const BACKGROUND_REFRESH_LEAD_MS = 30 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_DELAY_MS = 10 * 1000;
const SENSITIVE_PROVIDERS = new Set(["antigravity", "gemini-cli"]);

let started = false;
let intervalHandle = null;
let initialTimeoutHandle = null;
let tickRunning = false;

function isTruthyEnv(value) {
  if (value == null || value === "") return false;
  const v = String(value).trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function isNonServerRuntime() {
  if (typeof window !== "undefined") return true;
  const phase = process.env.NEXT_PHASE || "";
  if (phase === "phase-production-build" || phase === "phase-export" || phase === "phase-static") {
    return true;
  }
  // Next.js build / static generation markers
  if (process.env.NEXT_RUNTIME === "edge") return true;
  return false;
}

/**
 * Pure selection: OAuth connections with a refreshToken whose access token
 * expires within max(provider on-request lead, BACKGROUND_REFRESH_LEAD_MS); for lifetime-aware
 * providers within their lifetime-scaled lead, and not refreshed in the last 5 minutes.
 *
 * @param {Array<object>} connections
 * @param {number} [nowMs]
 * @returns {Array<object>}
 */
export function selectConnectionsNeedingRefresh(connections, nowMs = Date.now()) {
  if (!Array.isArray(connections) || connections.length === 0) return [];

  const out = [];
  for (const conn of connections) {
    if (!conn) continue;

    const authType = String(conn.authType || "")
      .toLowerCase()
      .replace(/_/g, "");
    if (authType !== "oauth") continue;
    // YAN-1038: a rejected refresh token is dead; retrying every tick only burns requests.
    if (!conn.refreshToken || getReauthRequired(conn)) continue;

    const expiresAtMs = getSchedulingExpiryMs(conn.provider, conn, nowMs);
    if (expiresAtMs === null) continue;

    let leadMs;
    if (isLifetimeAware(conn.provider)) {
      if (isProactiveRefreshThrottled(conn.provider, conn, nowMs)) continue;
      leadMs = getEffectiveRefreshLeadMs(conn.provider, conn, nowMs);
    } else {
      const providerLead = getRefreshLeadMs(conn.provider);
      leadMs = Math.max(
        Number.isFinite(providerLead) ? providerLead : 0,
        BACKGROUND_REFRESH_LEAD_MS,
      );
    }

    if (expiresAtMs - nowMs < leadMs) {
      out.push(conn);
    }
  }
  return out;
}

async function loadActiveConnections() {
  // Dynamic import avoids circular load with db / app graph at module eval time.
  const { getProviderConnectionsUnscoped } = await import("../../lib/db/repos/connectionsRepo.js");
  // YAN-3215: removed providers keep their rows but are never refreshed.
  const connections = await getProviderConnectionsUnscoped({ isActive: true });
  return connections.filter((c) => !isRetiredProvider(c.provider));
}

async function refreshOne(connection) {
  const { checkAndRefreshToken } = await import("./tokenRefresh.js");
  // Resolve the connection's proxy config so refresh honours the pool's
  // strictProxy flag (YAN-651): never fall back to direct when strict is on.
  const { resolveConnectionProxyConfig } = await import("../../lib/network/connectionProxy.js");
  const cfg = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  const proxyOptions = proxyOptionsFromConfig(cfg);
  return checkAndRefreshToken(connection.provider, connection, { force: true, proxyOptions });
}

/**
 * Unflagged access-token-only rows (no refresh token) already past their expiry:
 * nothing can refresh them, so the tick only persists the flag (no network).
 * @param {Array<object>} connections
 * @param {number} [nowMs]
 */
export function selectExpiredAccessTokenOnly(connections, nowMs = Date.now()) {
  if (!Array.isArray(connections)) return [];
  return connections.filter(
    (c) => c && !getReauthRequired(c) && isAccessTokenOnlyExpired(c.provider, c, nowMs),
  );
}

async function flagExpiredOne(connection) {
  const { flagExpiredAccessTokenRow } = await import("./reauthRequired.js");
  return flagExpiredAccessTokenRow(connection, connection.provider);
}

/**
 * One scheduler tick. Fail-open at top level and per connection.
 * @param {{ loadConnections?: Function, refreshConnection?: Function, flagExpired?: Function }} [deps]
 */
export async function runBackgroundTokenRefreshTick(deps = {}) {
  if (tickRunning) return;
  tickRunning = true;
  try {
    const load = deps.loadConnections || loadActiveConnections;
    const refresh = deps.refreshConnection || refreshOne;
    const sleep = deps.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));

    const connections = await load();

    // YAN-1038: persist the re-authentication state for dead access-token-only rows.
    const flagExpired = deps.flagExpired || flagExpiredOne;
    for (const conn of selectExpiredAccessTokenOnly(connections, Date.now())) {
      try {
        await flagExpired(conn);
      } catch (err) {
        log.warn("BG_TOKEN_REFRESH", "Re-authentication flag failed (swallowed)", {
          id: conn?.id,
          provider: conn?.provider,
          error: err?.message ?? String(err),
        });
      }
    }

    const due = selectConnectionsNeedingRefresh(connections, Date.now());

    if (due.length === 0) return;

    const baseSensitiveDelay = Number(process.env.BG_REFRESH_GOOGLE_DELAY_MS) || 12_000;
    const baseNormalDelay = Number(process.env.BG_REFRESH_DELAY_MS) || 1_500;

    for (let i = 0; i < due.length; i++) {
      const conn = due[i];
      try {
        await refresh(conn);
        log.info("BG_TOKEN_REFRESH", "Connection refresh finished", {
          id: conn.id,
          email: conn.email || conn.name || conn.id,
          provider: conn.provider,
        });
      } catch (err) {
        log.warn("BG_TOKEN_REFRESH", "Connection refresh failed (swallowed)", {
          id: conn?.id,
          email: conn?.email || conn?.name || conn?.id,
          provider: conn?.provider,
          error: err?.message ?? String(err),
        });
      }

      // Sequential delay between accounts to prevent bursting upstream providers (especially Google Cloud)
      if (i < due.length - 1) {
        const isSensitive = SENSITIVE_PROVIDERS.has(conn.provider);
        const baseDelay = isSensitive ? baseSensitiveDelay : baseNormalDelay;
        const jitter = isSensitive ? Math.floor(Math.random() * 4000) : 200;
        await sleep(baseDelay + jitter);
      }
    }
  } catch (err) {
    log.warn("BG_TOKEN_REFRESH", "Tick failed (swallowed)", {
      error: err?.message ?? String(err),
    });
  } finally {
    tickRunning = false;
  }
}

/**
 * Start the background interval. Safe to call multiple times (no-op if already started).
 * @param {{ intervalMs?: number }} [opts]
 * @returns {boolean} true if started this call
 */
export function startBackgroundTokenRefresh({ intervalMs } = {}) {
  if (started) return false;
  if (isTruthyEnv(process.env.DISABLE_BACKGROUND_TOKEN_REFRESH)) return false;
  if (isNonServerRuntime()) return false;

  started = true;
  const period = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_INTERVAL_MS;

  const safeTick = () => {
    runBackgroundTokenRefreshTick().catch((err) => {
      log.warn("BG_TOKEN_REFRESH", "Unhandled tick rejection (swallowed)", {
        error: err?.message ?? String(err),
      });
    });
  };

  // First pass soon after boot so idle connections don't wait a full interval.
  initialTimeoutHandle = setTimeout(safeTick, INITIAL_DELAY_MS);
  if (initialTimeoutHandle.unref) initialTimeoutHandle.unref();

  intervalHandle = setInterval(safeTick, period);
  if (intervalHandle.unref) intervalHandle.unref();

  return true;
}

export function stopBackgroundTokenRefresh() {
  if (initialTimeoutHandle) {
    clearTimeout(initialTimeoutHandle);
    initialTimeoutHandle = null;
  }
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  if (started) {
    started = false;
  }
}
