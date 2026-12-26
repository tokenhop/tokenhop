/**
 * Claude usage handler
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { boundedMap, hashCacheKey } from "../../utils/boundedMap.js";
import { MEMORY_CONFIG } from "../../config/runtimeConfig.js";
import { ANTHROPIC_API_VERSION } from "../../providers/shared.js";
import { U, parseResetTime } from "./shared.js";
import { sanitizePlanTier } from "../quotaSnapshot.js";

// Claude API config (urls from registry, apiVersion is header logic kept here)
const CLAUDE_CONFIG = {
  oauthUsageUrl: U("claude").oauthUrl,
  usageUrl: U("claude").orgUrl,
  settingsUrl: U("claude").settingsUrl,
  apiVersion: ANTHROPIC_API_VERSION,
};

// OAuth usage endpoint rate-limits (429); cool down per-token to stop hammering it.
// Only the quota endpoint is affected — chat with the same token still works.
const OAUTH_429_COOLDOWN_MS = 180000;
const OAUTH_COOLDOWN_MAX_SIZE = MEMORY_CONFIG.oauthCooldownMaxSize;
const oauthCooldown = boundedMap(OAUTH_COOLDOWN_MAX_SIZE, {
  isExpired: (cooldownUntil, now) => cooldownUntil <= now,
});

// Dedup + short TTL cache per access token hash. Many tabs / many accounts / auto-refresh
// all funnel through here; without this each call hits Anthropic and triggers 429.
// Fresh results serve directly for USAGE_CACHE_TTL_MS; stale results remain eligible as
// soft-failure fallbacks until USAGE_STALE_TTL_MS before being swept on write.
const USAGE_CACHE_TTL_MS = 300000;
const USAGE_STALE_TTL_MS = 3600000;
const USAGE_CACHE_MAX_SIZE = MEMORY_CONFIG.usageCacheMaxSize;
const usageCache = boundedMap(USAGE_CACHE_MAX_SIZE, {
  isExpired: (entry, now) => entry.staleUntil <= now,
}); // sha256(token) -> { result, expiresAt, staleUntil }
// Track pending requests outside usageCache so result-cache capacity eviction
// cannot drop deduplication; entries are always removed on settlement.
const usageInflight = new Map(); // sha256(token) -> Promise

export async function getClaudeUsage(accessToken, proxyOptions = null, options = {}) {
  const force = options?.force === true;
  const cacheKey = accessToken ? hashCacheKey(accessToken) : null;

  // Serve in-flight or fresh cached result (skip on manual force)
  let stale = null;
  if (!force && cacheKey) {
    const pending = usageInflight.get(cacheKey);
    if (pending) return pending;
    const hit = usageCache.get(cacheKey);
    if (hit) {
      if (hit.expiresAt > Date.now()) return hit.result;
      stale = hit.result;
    }
  }

  let promise;
  promise = (async () => {
    try {
      const result = await fetchClaudeUsageRaw(accessToken, proxyOptions, cacheKey);
      // Only cache real quota data, not soft-failure {message: ...} payloads.
      // Check ownership so an older request finishing late cannot overwrite a newer result.
      if (cacheKey && result?.quotas && usageInflight.get(cacheKey) === promise) {
        const now = Date.now();
        usageCache.set(cacheKey, {
          result,
          expiresAt: now + USAGE_CACHE_TTL_MS,
          staleUntil: now + USAGE_STALE_TTL_MS,
        });
      }
      if (result?.quotas) return result;
      // Soft failure (429/error): prefer the last good read over a transient error
      if (stale) return stale;
      return result;
    } finally {
      if (cacheKey && usageInflight.get(cacheKey) === promise) {
        usageInflight.delete(cacheKey);
      }
    }
  })();

  if (cacheKey) usageInflight.set(cacheKey, promise);
  return promise;
}

async function fetchClaudeUsageRaw(accessToken, proxyOptions = null, cacheKey = null) {
  try {
    // Skip OAuth usage call while this token is cooling down from a recent 429
    const cooldownKey = cacheKey || (accessToken ? hashCacheKey(accessToken) : null);
    const cooldownUntil = cooldownKey ? oauthCooldown.get(cooldownKey) : undefined;
    if (cooldownUntil && Date.now() < cooldownUntil) {
      return await getClaudeUsageLegacy(accessToken, proxyOptions);
    }

    // Primary: OAuth usage endpoint (Claude Code consumer OAuth tokens)
    const oauthResponse = await proxyAwareFetch(
      CLAUDE_CONFIG.oauthUsageUrl,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "anthropic-beta": "oauth-2025-04-20",
          "anthropic-version": CLAUDE_CONFIG.apiVersion,
        },
      },
      proxyOptions,
    );

    if (oauthResponse.ok) {
      const data = await oauthResponse.json();
      const quotas = {};

      // utilization = % USED (e.g. 87 means 87% used, 13% remaining)
      const hasUtilization = (window) =>
        window && typeof window === "object" && typeof window.utilization === "number";

      const createQuotaObject = (window) => {
        const used = window.utilization;
        const remaining = Math.max(0, 100 - used);
        return {
          used,
          total: 100,
          remaining,
          remainingPercentage: remaining,
          resetAt: parseResetTime(window.resets_at),
          unlimited: false,
        };
      };

      if (hasUtilization(data.five_hour)) {
        quotas["session (5h)"] = createQuotaObject(data.five_hour);
      }

      if (hasUtilization(data.seven_day)) {
        quotas["weekly (7d)"] = createQuotaObject(data.seven_day);
      }

      // Parse model-specific weekly windows (e.g. seven_day_sonnet, seven_day_opus)
      for (const [key, value] of Object.entries(data)) {
        if (key.startsWith("seven_day_") && key !== "seven_day" && hasUtilization(value)) {
          const modelName = key.replace("seven_day_", "");
          quotas[`weekly ${modelName} (7d)`] = createQuotaObject(value);
        }
      }

      // Model-scoped weekly limits (e.g. Fable) arrive in limits[], not as
      // seven_day_* keys: { kind: "weekly_scoped", percent, resets_at,
      // scope: { model: { display_name: "Fable" } } }. No limits entry means
      // the account has no such window — omit the row, never fabricate one.
      if (Array.isArray(data.limits)) {
        for (const limit of data.limits) {
          if (limit?.kind !== "weekly_scoped") continue;
          const modelName = String(limit?.scope?.model?.display_name || "")
            .trim()
            .toLowerCase();
          if (!modelName || typeof limit.percent !== "number") continue;
          quotas[`weekly ${modelName} (7d)`] = createQuotaObject({
            utilization: Math.max(0, Math.min(100, limit.percent)),
            resets_at: limit.resets_at,
          });
        }
      }

      return {
        plan: "Claude Code",
        extraUsage: data.extra_usage ?? null,
        quotas,
      };
    }

    // Cool down OAuth usage polling after a 429 (quota endpoint only)
    if (oauthResponse.status === 429 && cooldownKey) {
      oauthCooldown.set(cooldownKey, Date.now() + OAUTH_429_COOLDOWN_MS);
    }

    // Fallback: legacy settings + org usage endpoint
    console.warn(
      `[Claude Usage] OAuth endpoint returned ${oauthResponse.status}, falling back to legacy`,
    );
    return await getClaudeUsageLegacy(accessToken, proxyOptions);
  } catch (error) {
    return { message: `Claude connected. Unable to fetch usage: ${error.message}` };
  }
}

function getClaudeProfileUrl() {
  return U("claude").profileUrl;
}

/**
 * Fetch the Claude plan tier from the OAuth profile endpoint.
 * Never throws; returns the sanitized tier string or null.
 */
export async function fetchClaudePlanTier(accessToken, proxyOptions = null) {
  try {
    if (!accessToken) return null;
    const response = await proxyAwareFetch(
      getClaudeProfileUrl(),
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "anthropic-beta": "oauth-2025-04-20",
          "anthropic-version": CLAUDE_CONFIG.apiVersion,
        },
      },
      proxyOptions,
    );
    if (response.status === 403) return null;
    if (!response.ok) return null;
    const data = await response.json();
    return sanitizePlanTier(data?.organization?.rate_limit_tier);
  } catch {
    return null;
  }
}

/**
 * Legacy Claude usage for API key / org admin users
 */
async function getClaudeUsageLegacy(accessToken, proxyOptions = null) {
  try {
    const settingsResponse = await proxyAwareFetch(
      CLAUDE_CONFIG.settingsUrl,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "anthropic-version": CLAUDE_CONFIG.apiVersion,
        },
      },
      proxyOptions,
    );

    if (settingsResponse.ok) {
      const settings = await settingsResponse.json();

      if (settings.organization_id) {
        const usageResponse = await proxyAwareFetch(
          CLAUDE_CONFIG.usageUrl.replace("{org_id}", settings.organization_id),
          {
            method: "GET",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "anthropic-version": CLAUDE_CONFIG.apiVersion,
            },
          },
          proxyOptions,
        );

        if (usageResponse.ok) {
          const usage = await usageResponse.json();
          return {
            plan: settings.plan || "Unknown",
            organization: settings.organization_name,
            quotas: usage,
          };
        }
      }

      return {
        plan: settings.plan || "Unknown",
        organization: settings.organization_name,
        message: "Claude connected. Usage details require admin access.",
      };
    }

    return { message: "Claude connected. Usage API requires admin permissions." };
  } catch (error) {
    return { message: `Claude connected. Unable to fetch usage: ${error.message}` };
  }
}

export const __test__ = {
  usageCache,
  usageInflight,
  oauthCooldown,
  USAGE_CACHE_TTL_MS,
  USAGE_STALE_TTL_MS,
  USAGE_CACHE_MAX_SIZE,
  OAUTH_429_COOLDOWN_MS,
  OAUTH_COOLDOWN_MAX_SIZE,
};
