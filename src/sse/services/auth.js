import {
  getProviderConnectionsUnscoped,
  validateApiKey,
  updateProviderConnectionUnscoped,
  mutateProviderConnectionUnscoped,
  getProxyPools,
  getEffectivePreferences,
  mutateBillingLockUnscoped,
} from "@/lib/db/index.js";
import { resolveConnectionProxyConfig, pickProxyPoolId } from "@/lib/network/connectionProxy";
import {
  formatRetryAfter,
  buildBillingLock,
  canBillingLock,
  checkFallbackError,
  getBillingLock,
  isBillingExhausted,
  isModelLockActive,
  buildModelLockUpdate,
  buildQuotaLockMeta,
  QUOTA_KEY_WINDOW_PREFIX,
  getModelLockMetaKey,
  isQuotaLockMeta,
  getModelLockUntil,
} from "open-sse/services/accountFallback.js";
import { getActiveReliabilityPolicy } from "open-sse/config/reliabilityPolicy.js";
import { BILLING_UNAVAILABLE_MESSAGE } from "open-sse/config/errorConfig.js";
import { isClientAttestationDenied } from "open-sse/utils/error.js";
import {
  allowsPaidCreditFallback,
  getExhaustedUntil,
  getSnapshot,
  hasLiveExhaustedWindow,
} from "open-sse/services/quotaSnapshot.js";
import { resolveProviderId, FREE_PROVIDERS } from "@/shared/constants/providers.js";
import { extractClientApiKey } from "@/lib/auth/clientApiKey.js";
import { getGatewayConnections, requireGatewayWorkspace } from "@/lib/auth/gatewayResources.js";
import { isRetiredProvider } from "open-sse/config/retiredProviders.js";
import { getAntigravityQuotaCache } from "./antigravityQuota.js";
import * as selection from "./accountSelection.js";
import {
  accountPinKey,
  accountPins,
  clearAccountPins,
  pendingAccountPins,
} from "open-sse/services/cacheAffinity.js";
import { boundedMap } from "open-sse/utils/boundedMap.js";
import {
  checkAndReserveGrant,
  grantAllowsModel,
  grantEstimator,
  grantLimitedResult,
  grantLimitHit,
  releaseGrantReservation,
} from "./grantRateLimiter.js";
import {
  budgetLimitedResult,
  grantBudgetContext,
  grantBudgetLimit,
  reserveGrantBudget,
} from "./budgetGuard.js";
import {
  getReauthRequired,
  needsReauthentication,
  reauthLimitedResult,
} from "open-sse/services/reauthState.js";
import { resolveOpenAICompatibleConnectionApiType } from "./model.js";
import { handleReauthOnFailure, scheduleFlagExpiredAccessToken } from "./reauthRequired.js";
import * as log from "../utils/logger.js";

// Per-key mutex chain tails to prevent race conditions during account selection.
// Key: `${workspaceId}:${providerId}` under a gateway principal, null (one global
// slot, the legacy behavior) otherwise. Entries drain when their chain ends.
const selectionMutexes = new Map();

// SWRR cursor, keyed by provider. Threshold/sticky counts live in the DB.
const weightedStates = boundedMap(1000);

/**
 * Reset in-memory account selection state (SWRR cursors + conversation pins).
 * @param {string} [providerId] - Limit to one provider; omit for all.
 * @param {{ workspaceId?: string|null }} [scope] - With a workspace id only that
 *   workspace's cursors (`${workspaceId}:${provider}`) and pins are cleared;
 *   without one every workspace (and the legacy path) is reset.
 */
export function resetAccountSelection(providerId, { workspaceId } = {}) {
  const id = providerId ? (resolveProviderId(providerId) ?? providerId) : undefined;
  const scoped = typeof workspaceId === "string" && workspaceId !== "";
  clearAccountPins(id, scoped ? { workspaceId } : {});
  if (!id && !scoped) return weightedStates.clear();
  // Keys: `${provider}` (legacy) or `${workspaceId}:${provider}` (YAN-363).
  for (const key of [...weightedStates.keys()]) {
    const hit = scoped
      ? id
        ? key === `${workspaceId}:${id}`
        : key.startsWith(`${workspaceId}:`)
      : key === id || key.endsWith(`:${id}`);
    if (hit) weightedStates.delete(key);
  }
}

const GITHUB_MONTHLY_USAGE_LIMIT = "you've reached your additional usage limit for your plan";

function githubMonthlyResetMs(status, errorText, provider) {
  if (resolveProviderId(provider) !== "github" || Number(status) !== 402) return null;
  if (
    !String(errorText || "")
      .toLowerCase()
      .includes(GITHUB_MONTHLY_USAGE_LIMIT)
  )
    return null;
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
}

// Granted connections are shared state: never persist per-use rotation counters
// on them (in-memory SWRR cursor stays per workspace).
const persistUse = (connection, patch) =>
  connection.grantId ? undefined : updateProviderConnectionUnscoped(connection.id, patch);

// A pinned turn refreshes lastUsedAt (the dashboard "last used" and the rotation
// recency order) at most this often per connection; it never touches the sticky counter.
const PINNED_LAST_USED_THROTTLE_MS = 60 * 1000;

function pinnedUseIsStale(connection) {
  const last = Date.parse(connection.lastUsedAt);
  return !Number.isFinite(last) || Date.now() - last > PINNED_LAST_USED_THROTTLE_MS;
}

/**
 * Account-pin handle (YAN-1222): the pin is written only when the account served.
 * `token` marks the provisional pin this selection wrote (if any) so releasing a
 * failed attempt never drops another request's provisional pin.
 */
function createAffinityHandle(affinityKey, connectionId, token) {
  const handle = {
    commit() {
      accountPins.set(affinityKey, connectionId);
      if (pendingAccountPins.peek(affinityKey)?.connectionId === connectionId) {
        pendingAccountPins.delete(affinityKey);
      }
    },
    /**
     * Commit for a write deferred until an enclosing combo/fusion serves
     * (YAN-1673): a pin some other call wrote in the meantime (e.g. a fusion judge
     * that failed over to another account) wins over this late write, and a pin
     * removed by a bulk reset of the account pin store since serve stays removed
     * (generation check; YAN-1676).
     */
    deferredCommit() {
      const seen = accountPins.version(affinityKey);
      const seenGen = accountPins.generation();
      return () => {
        const now = accountPins.version(affinityKey);
        if (now !== undefined ? now === seen : accountPins.generation() === seenGen)
          handle.commit();
        else handle.release();
      };
    },
    release() {
      if (token && pendingAccountPins.peek(affinityKey)?.token === token) {
        pendingAccountPins.delete(affinityKey);
      }
    },
  };
  return handle;
}

/**
 * Get provider credentials from the db layer
 * Filters out unavailable accounts and returns the selected account based on strategy
 * @param {string} provider - Provider name
 * @param {Set<string>|string|null} excludeConnectionIds - Connection ID(s) to exclude (for retry with next account)
 * @param {string|null} model - Model name for per-model rate limit filtering
 */
export async function getProviderCredentials(
  provider,
  excludeConnectionIds = null,
  model = null,
  options = {},
) {
  // Normalize to Set for consistent handling
  const excludeSet =
    excludeConnectionIds instanceof Set
      ? excludeConnectionIds
      : excludeConnectionIds
        ? new Set([excludeConnectionIds])
        : new Set();
  const preferredConnectionId = options?.preferredConnectionId || null;
  // Acquire mutex to prevent race conditions
  const mutexKey = options?.principal
    ? `${options.principal.workspaceId}:${resolveProviderId(provider) ?? provider}`
    : null;
  const currentMutex = selectionMutexes.get(mutexKey) ?? Promise.resolve();
  let resolveMutex;
  const tail = new Promise((resolve) => {
    resolveMutex = resolve;
  });
  selectionMutexes.set(mutexKey, tail);

  try {
    await currentMutex;

    await requireGatewayWorkspace(options?.principal);

    // Resolve alias to provider ID (e.g., "kc" -> "kilocode")
    const providerId = resolveProviderId(provider);

    // Old connections can still exist. Never pass their credentials to the
    // default OpenAI executor now that these providers have no transport.
    if (["trae", "windsurf", "devin-cli"].includes(providerId)) return null;

    // Inject a virtual connection for no-auth free providers (with optional proxy pool from settings)
    if (FREE_PROVIDERS[providerId]?.noAuth) {
      const settings =
        options?.settings ?? (await getEffectivePreferences(options?.principal ?? null));
      const override = (settings.providerStrategies || {})[providerId] || {};
      const strategy = override.rotateStrategy || "none";
      let pickedId = override.proxyPoolId || null;
      if (strategy !== "none") {
        const allPools = await getProxyPools({ isActive: true });
        const poolIds = allPools.filter((p) => p.proxyUrl).map((p) => p.id);
        const poolKey = options?.principal
          ? `${options.principal.workspaceId}:${providerId}`
          : providerId;
        pickedId = pickProxyPoolId(poolIds, strategy, poolKey);
      }
      const resolvedProxy = await resolveConnectionProxyConfig({ proxyPoolId: pickedId || "" });
      // A failed pool lookup must never become all-off proxy options: the call would
      // go direct even for a Strict Proxy pool. Treat the public provider as unavailable.
      if (resolvedProxy?.source === "error") {
        log.warn("AUTH", `${provider} | proxy pool lookup failed, provider unavailable`);
        return null;
      }
      return {
        id: "noauth",
        connectionName: "Public",
        isActive: true,
        accessToken: "public",
        providerSpecificData: {
          connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
          connectionProxyUrl: resolvedProxy.connectionProxyUrl,
          connectionNoProxy: resolvedProxy.connectionNoProxy,
          connectionProxyPoolId: resolvedProxy.proxyPoolId || null,
          vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
          strictProxy: resolvedProxy.strictProxy === true,
        },
      };
    }

    // YAN-3215: a removed provider's saved connections are never routed.
    if (isRetiredProvider(providerId)) {
      log.warn("AUTH", `Retired provider ${provider}: saved connections are not routed`);
      return null;
    }
    const connections = await (options?.principal
      ? getGatewayConnections(options.principal, { provider: providerId, isActive: true })
      : getProviderConnectionsUnscoped({ provider: providerId, isActive: true }));
    log.debug(
      "AUTH",
      `${provider} | total connections: ${connections.length}, excludeIds: ${excludeSet.size > 0 ? [...excludeSet].join(",") : "none"}, model: ${model || "any"}`,
    );

    if (connections.length === 0) {
      log.warn("AUTH", `No credentials for ${provider}`);
      return null;
    }

    // Antigravity quota cache is lazy: only populated after that account returns 409/429.
    const isAntigravity = providerId === "antigravity";
    const antigravityQuotaCache = isAntigravity && model ? getAntigravityQuotaCache() : null;

    // Filter out model-locked, excluded, quota-snapshot-exhausted (YAN-384), and
    // Antigravity quota-exhausted connections. Unknown quota stays eligible.
    const quotaExpiries = [];
    // YAN-3372: opted-in accounts kept routable only by paid credit (YAN-2449).
    const paidCreditOnly = new Set();
    const grantLimits = [];
    const budgetLimits = [];
    const estimateTokens = grantEstimator(options?.estimateTokens);
    // YAN-372: grant budgets apply only when routed through that grant; null
    // (zero cost) outside a budgeted request or when no grant budget exists.
    const budgetCtx = grantBudgetContext();
    let reauthSkipped = 0;
    const eligibleConnections = connections.filter((c) => {
      if (excludeSet.has(c.id)) return false;
      // YAN-1041: connection-wide credit lock. Runs before the grant checks and
      // the preferred-connection bypass below, so no model, grant view or pin
      // reaches an out-of-credit key until the probe clears it.
      if (getBillingLock(c)) return false;
      // YAN-1038: refresh token rejected / access token expired with nothing to
      // refresh it. Skipped for every model, before the preferred-connection bypass.
      if (needsReauthentication(c.provider || providerId, c)) {
        reauthSkipped += 1;
        // Expired access-token-only rows (no stored expiry, raw-JWT imports) are
        // flagged lazily so the dashboard shows them; never blocks selection.
        if (!getReauthRequired(c)) scheduleFlagExpiredAccessToken(c, c.provider || providerId);
        return false;
      }
      if (isModelLockActive(c, model)) return false;
      if (c.grantId) {
        if (!grantAllowsModel(c, providerId, model, c.id === preferredConnectionId)) return false;
        const hit = grantLimitHit(c, c.grantTpm != null ? estimateTokens() : 0);
        if (hit) {
          grantLimits.push(hit);
          return false;
        }
        const budgetHit = grantBudgetLimit(c.grantId, budgetCtx);
        if (budgetHit) {
          budgetLimits.push(budgetHit);
          return false;
        }
      }
      // Antigravity: skip if live quota exhausted for this model
      if (isAntigravity && model && antigravityQuotaCache) {
        const quota = antigravityQuotaCache.get(c.id)?.[model];
        if (
          quota &&
          quota.remainingPercentage <= 0 &&
          quota.resetAt &&
          new Date(quota.resetAt).getTime() > Date.now()
        ) {
          const account = c.id?.slice(0, 8) || "unknown";
          log.info(
            "AG_QUOTA",
            `${account} | CACHE_BLOCK ${model} — skip upstream until ${quota.resetAt}`,
          );
          return false;
        }
      }
      // After the Antigravity block so its exact resetAt wins for retry timing.
      // An explicit x-connection-id pin (e.g. video job polling) is account-bound:
      // skipping it would silently swap accounts, so the pin wins over quota.
      if (c.id === preferredConnectionId) return true;
      const snapshot = getSnapshot(c.id);
      // YAN-2449: an opted-in connection with paid credit left stays routable
      // while an included window is exhausted (off by default).
      const ownSnapshot = snapshot && resolveProviderId(snapshot.provider) === providerId;
      if (ownSnapshot && allowsPaidCreditFallback(c, snapshot)) {
        if (hasLiveExhaustedWindow(snapshot, model)) paidCreditOnly.add(c.id);
        return true;
      }
      const quotaUntil = ownSnapshot ? getExhaustedUntil(snapshot, model) : 0;
      if (quotaUntil) {
        const until = new Date(quotaUntil).toISOString();
        quotaExpiries.push(until);
        log.info("AUTH", `${c.id?.slice(0, 8)} | QUOTA_SKIP ${model || "all"} until ${until}`);
        return false;
      }
      return true;
    });

    // A failed proxy lookup resolves to all-off options, which would send the call
    // direct even for a Strict Proxy pool. Skip such accounts like any unavailable one.
    const proxyByConnection = new Map();
    const proxyResults = await Promise.all(
      eligibleConnections.map((c) => resolveConnectionProxyConfig(c.providerSpecificData || {})),
    );
    const availableConnections = [];
    eligibleConnections.forEach((c, i) => {
      if (proxyResults[i]?.source === "error") {
        log.warn("AUTH", `${provider} | ${c.id?.slice(0, 8)} | PROXY_LOOKUP_FAILED skip account`);
        return;
      }
      proxyByConnection.set(c.id, proxyResults[i]);
      availableConnections.push(c);
    });
    // YAN-3372: free quota first under every strategy. While any account still has
    // included quota, paid-credit-only accounts are not candidates (an explicit
    // x-connection-id pin still wins).
    if (availableConnections.some((c) => !paidCreditOnly.has(c.id))) {
      for (let i = availableConnections.length - 1; i >= 0; i--) {
        const id = availableConnections[i].id;
        if (paidCreditOnly.has(id) && id !== preferredConnectionId) {
          availableConnections.splice(i, 1);
        }
      }
    }

    if (reauthSkipped > 0) log.debug("AUTH", `${provider} | REAUTH_SKIP ${reauthSkipped}`);
    log.debug(
      "AUTH",
      `${provider} | available: ${availableConnections.length}/${connections.length}`,
    );
    connections.forEach((c) => {
      const excluded = excludeSet.has(c.id);
      const locked = isModelLockActive(c, model);
      if (excluded || locked) {
        const lockUntil = getModelLockUntil(c, model);
        log.debug(
          "AUTH",
          `  → ${c.id?.slice(0, 8)} | ${excluded ? "excluded" : ""} ${locked ? `modelLocked(${model}) until ${lockUntil}` : ""}`,
        );
      }
    });

    if (availableConnections.length === 0) {
      // Find earliest persistent lock or lazy Antigravity quota-cache reset for retry timing.
      // Each blocker carries its owner so lastError/lastErrorCode describe the account that
      // actually unblocks first. Quota-snapshot/Antigravity-cache entries own no connection.
      const blockers = [
        ...connections
          .filter((c) => isModelLockActive(c, model))
          .map((c) => ({ until: getModelLockUntil(c, model), conn: c })),
        // YAN-1041: billing-locked keys unblock at their next probe (never in the past).
        ...connections.filter(getBillingLock).map((c) => ({
          until: new Date(
            Math.max(Date.parse(getBillingLock(c).nextProbeAt) || 0, Date.now() + 1000),
          ).toISOString(),
          conn: c,
          billing: true,
        })),
        ...quotaExpiries.map((until) => ({ until })),
      ];
      if (isAntigravity && model && antigravityQuotaCache) {
        connections.forEach((c) => {
          const resetAt = antigravityQuotaCache.get(c.id)?.[model]?.resetAt;
          if (resetAt && new Date(resetAt).getTime() > Date.now())
            blockers.push({ until: resetAt });
        });
      }
      // Compare by parsed time: lock ISO and Antigravity resetAt formats may differ.
      let earliestBlocker = null;
      for (const b of blockers) {
        if (!b.until) continue;
        if (!earliestBlocker || Date.parse(b.until) < Date.parse(earliestBlocker.until)) {
          earliestBlocker = b;
        }
      }
      if (earliestBlocker) {
        const earliest = earliestBlocker.until;
        const lastError = earliestBlocker.billing
          ? `${BILLING_UNAVAILABLE_MESSAGE} (${getBillingLock(earliestBlocker.conn).code ?? "billing"})`
          : earliestBlocker.conn
            ? earliestBlocker.conn.lastError || null
            : "Quota exhausted";
        log.warn(
          "AUTH",
          `${provider} | all ${connections.length} accounts locked for ${model || "all"} (${formatRetryAfter(earliest)}) | lastError=${lastError?.slice(0, 50) ?? "none"}`,
        );
        return {
          allRateLimited: true,
          retryAfter: earliest,
          retryAfterHuman: formatRetryAfter(earliest),
          // Deliberately not "rate limit"/"quota exceeded": those text rules
          // back off, which would delay combo fallthrough to the next member.
          lastError,
          lastErrorCode: earliestBlocker.billing
            ? getBillingLock(earliestBlocker.conn).code
            : earliestBlocker.conn?.errorCode || null,
        };
      }
      if (grantLimits.length) {
        log.warn("AUTH", `${provider} | all candidates skipped by grant ${grantLimits[0]} limit`);
        return grantLimitedResult(grantLimits[0]);
      }
      if (budgetLimits.length) {
        log.warn("AUTH", `${provider} | all candidates skipped by grant budget`);
        return budgetLimitedResult(budgetLimits[0]);
      }
      // YAN-1286: every remaining candidate is flagged for re-authentication.
      // After the blocker/grant/budget checks so a mixed pool still reports its
      // earliest unblock time; the message wording never matches the backoff
      // text rules, so combos fall through immediately.
      // Only when EVERY candidate was skipped for re-auth: a pool that also
      // holds grant-disallowed (or otherwise skipped) rows is not an "all
      // accounts need re-authentication" situation, and after an excluded
      // (just-failed) account the handler must surface that real error.
      if (reauthSkipped > 0 && excludeSet.size === 0 && reauthSkipped === connections.length) {
        log.warn("AUTH", `${provider} | all ${reauthSkipped} accounts need re-authentication`);
        return reauthLimitedResult(providerId, reauthSkipped);
      }
      log.warn("AUTH", `${provider} | all ${connections.length} accounts unavailable`);
      return null;
    }

    const settings =
      options?.settings ?? (await getEffectivePreferences(options?.principal ?? null));
    // Per-provider strategy overrides global setting
    const providerOverride = (settings.providerStrategies || {})[providerId] || {};
    const strategy = providerOverride.fallbackStrategy || settings.fallbackStrategy || "fill-first";

    let connection;
    if (
      options?.principal &&
      preferredConnectionId &&
      !availableConnections.some((c) => c.id === preferredConnectionId)
    )
      return null;

    // Pin to preferred connection if specified and available. With a gateway
    // principal the pin must be a connection in that workspace: a foreign id
    // simply doesn't resolve, so no cross-workspace credential is ever used.
    if (preferredConnectionId) {
      connection = availableConnections.find((c) => c.id === preferredConnectionId);
      if (connection) {
        log.info(
          "AUTH",
          `${provider} | pinned to ${connection.id?.slice(0, 8)} (${connection.name || connection.email || "unnamed"})`,
        );
      }
    }
    // Cache affinity: keep a conversation on one account while it stays eligible.
    // Never with an explicit x-connection-id; the pin only reads the filtered set.
    const pinnable =
      !preferredConnectionId &&
      (strategy === "round-robin" || strategy === "weighted") &&
      providerOverride.cacheAffinity !== false;
    const workspaceId = options?.principal?.workspaceId ?? null;
    const affinityKey = pinnable
      ? accountPinKey(workspaceId, providerId, options?.conversationKey)
      : null;
    let pinKind = null; // "committed" | "pending" when the connection came from a pin
    if (!connection && affinityKey) {
      const pick = (pinnedId) =>
        selection.pickPinnedConnection({
          pinnedId,
          connections: availableConnections,
          strategy,
          provider: providerId,
          model,
        });
      // Committed pin first, else a concurrent first turn's provisional pin, so two
      // simultaneous first turns of one conversation land on one account.
      connection = pick(accountPins.get(affinityKey)); // get: renews the sliding TTL
      if (connection) {
        pinKind = "committed";
      } else {
        connection = pick(pendingAccountPins.peek(affinityKey)?.connectionId);
        if (connection) pinKind = "pending";
      }
      if (connection) log.info("AUTH", `${provider} | cache pin ${connection.id?.slice(0, 8)}`);
    }
    if (connection) {
      // Pinned (or explicit x-connection-id): skip the strategy and its sticky counter.
      // A committed pin keeps lastUsedAt fresh, throttled, and never the counter.
      if (pinKind === "committed" && pinnedUseIsStale(connection)) {
        await persistUse(connection, { lastUsedAt: new Date().toISOString() });
      }
    } else if (strategy === "weighted") {
      // Partition sticky state by workspace under gateway principals so two
      // workspaces never share rotation cursors on the same provider.
      const weightedKey = options?.principal
        ? `${options.principal.workspaceId}:${providerId}`
        : providerId;
      const stickyLimit = selection.resolveWeightedStickyLimit(
        providerId,
        providerOverride,
        settings,
      );
      const result = selection.selectWeightedConnection({
        connections: availableConnections,
        provider: providerId,
        model,
        stickyLimit,
        state: weightedStates.get(weightedKey),
      });
      connection = result.connection ?? availableConnections[0];
      weightedStates.set(weightedKey, result.nextState);
      // Persist sticky window exactly as round-robin does.
      await persistUse(connection, {
        lastUsedAt: new Date().toISOString(),
        consecutiveUseCount: result.continued ? (connection.consecutiveUseCount || 0) + 1 : 1,
      });
    } else if (strategy === "round-robin") {
      const stickyLimit =
        providerOverride.stickyRoundRobinLimit || settings.stickyRoundRobinLimit || 3;

      // Sort by lastUsed (most recent first) to find current candidate
      const byRecency = [...availableConnections].sort((a, b) => {
        if (!a.lastUsedAt && !b.lastUsedAt) return (a.priority || 999) - (b.priority || 999);
        if (!a.lastUsedAt) return 1;
        if (!b.lastUsedAt) return -1;
        return new Date(b.lastUsedAt) - new Date(a.lastUsedAt);
      });

      const current = byRecency[0];
      const currentCount = current?.consecutiveUseCount || 0;

      if (current && current.lastUsedAt && currentCount < stickyLimit) {
        // Stay with current account
        connection = current;
        // Update lastUsedAt and increment count (await to ensure persistence)
        await persistUse(connection, {
          lastUsedAt: new Date().toISOString(),
          consecutiveUseCount: (connection.consecutiveUseCount || 0) + 1,
        });
      } else {
        // Pick the least recently used (excluding current if possible)
        const sortedByOldest = [...availableConnections].sort((a, b) => {
          if (!a.lastUsedAt && !b.lastUsedAt) return (a.priority || 999) - (b.priority || 999);
          if (!a.lastUsedAt) return -1;
          if (!b.lastUsedAt) return 1;
          return new Date(a.lastUsedAt) - new Date(b.lastUsedAt);
        });

        connection = sortedByOldest[0];

        // Update lastUsedAt and reset count to 1 (await to ensure persistence)
        await persistUse(connection, {
          lastUsedAt: new Date().toISOString(),
          consecutiveUseCount: 1,
        });
      }
    } else {
      // Default: fill-first (already sorted by priority in getProviderConnectionsUnscoped)
      connection = availableConnections[0];
    }

    // Resolve before reserving grants so a failed node lookup never leaks a reservation.
    const apiTypePatch = String(connection.provider || providerId).startsWith("openai-compatible-")
      ? { apiType: await resolveOpenAICompatibleConnectionApiType(connection) }
      : {};

    // Reserve rpm/tpm on the chosen grant (sync check+reserve, atomic). A lost
    // race against another workspace using the same grant reads as rate-limited.
    let grantReservation = null;
    if (connection.grantId) {
      grantReservation = checkAndReserveGrant(
        connection,
        connection.grantTpm != null ? estimateTokens() : 0,
      );
      if (grantReservation === false) {
        return grantLimitedResult(grantLimitHit(connection, estimateTokens()) ?? "rpm");
      }
      // YAN-372: reserve the chosen grant's budgets (sync, atomic). The
      // request wrapper releases it when the response ends; fallback leaves it
      // held until then (bounded over-reservation, never under-counting).
      const budget = reserveGrantBudget(connection.grantId, budgetCtx);
      if (budget?.hit) {
        releaseGrantReservation(grantReservation);
        return budgetLimitedResult(budget.hit);
      }
    }

    const resolvedProxy = proxyByConnection.get(connection.id);
    // YAN-1222: never pin at selection. A first turn claims a short provisional pin
    // (so concurrent first turns converge) and the caller commits it once the account
    // served; a failed or hedge-losing attempt releases it. Only after the grant and
    // budget reservations succeeded.
    let affinity = null;
    if (affinityKey) {
      let token = null;
      if (pinKind === null) {
        token = Symbol("pendingAccountPin");
        pendingAccountPins.set(affinityKey, { connectionId: connection.id, token });
      }
      affinity = createAffinityHandle(affinityKey, connection.id, token);
    }

    const credentials = {
      grantId: connection.grantId ?? null,
      grantReservation,
      authType: connection.authType,
      apiKey: connection.apiKey,
      accessToken: connection.accessToken,
      refreshToken: connection.refreshToken,
      idToken: connection.idToken,
      expiresAt: connection.expiresAt,
      expiresIn: connection.expiresIn,
      lastRefreshAt: connection.lastRefreshAt,
      projectId: connection.projectId,
      connectionName:
        connection.displayName || connection.name || connection.email || connection.id,
      copilotToken: connection.providerSpecificData?.copilotToken,
      providerSpecificData: {
        ...(connection.providerSpecificData || {}),
        connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
        connectionProxyUrl: resolvedProxy.connectionProxyUrl,
        connectionNoProxy: resolvedProxy.connectionNoProxy,
        connectionProxyPoolId: resolvedProxy.proxyPoolId || null,
        vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
        strictProxy: resolvedProxy.strictProxy === true,
        ...apiTypePatch,
      },
      connectionId: connection.id,
      // Include current status for optimization check
      testStatus: connection.testStatus,
      lastError: connection.lastError,
      // Pass full connection for clearAccountError to read modelLock_* keys
      _connection: connection,
    };
    // Non-enumerable: stays out of spreads/serialization of the credentials object.
    if (affinity) Object.defineProperty(credentials, "affinity", { value: affinity });
    return credentials;
  } finally {
    resolveMutex();
    if (selectionMutexes.get(mutexKey) === tail) selectionMutexes.delete(mutexKey);
  }
}

/**
 * Mark account+model as unavailable — locks modelLock_${model} in DB.
 * All errors (429, 401, 5xx, etc.) lock per model, not per account.
 * @param {string} connectionId
 * @param {number} status - HTTP status code from upstream
 * @param {string} errorText
 * @param {string|null} provider
 * @param {string|null} model - The specific model that triggered the error
 * @returns {{ shouldFallback: boolean, cooldownMs: number }}
 */
export async function markAccountUnavailable(
  connectionId,
  status,
  errorText,
  provider = null,
  model = null,
  resetsAtMs = null,
  { grantId = null } = {},
) {
  if (!connectionId || connectionId === "noauth") return { shouldFallback: false, cooldownMs: 0 };
  // Client-attestation 403: this client is not allowed to use the key. Try the next
  // connection for this request, but write nothing: no model lock, error state or
  // backoff, so no cooldown/reset hint reaches the caller and other clients' keys stay usable.
  if (isClientAttestationDenied(status, errorText)) return { shouldFallback: true, cooldownMs: 0 };
  // YAN-369 (ADR-0006): a grantee's failure falls back for this request only;
  // it never locks or cools down the owner's connection row.
  if (grantId) {
    const { shouldFallback } = checkFallbackError(
      status,
      errorText,
      0,
      null,
      resolveProviderId(provider) ?? provider,
    );
    return { shouldFallback: !!shouldFallback, cooldownMs: 0 };
  }
  const connections = await getProviderConnectionsUnscoped({ provider });
  const conn = connections.find((c) => c.id === connectionId);
  const backoffLevel = conn?.backoffLevel || 0;
  const providerId = resolveProviderId(provider) ?? provider;

  // YAN-1038: a connection that needs re-authentication falls through at once and
  // keeps its precise state (no 2-min model lock, no "unavailable" overwrite).
  const reauth = conn
    ? await handleReauthOnFailure({ conn, connectionId, status, errorText, providerId })
    : null;
  if (reauth) return reauth;

  // YAN-1041: credit exhaustion on an API-key connection locks the whole key
  // (billingLock), not one model. Subscription/OAuth connections and providers
  // with no probe spec fall through to the ordinary per-model handling.
  if (conn && canBillingLock(conn) && isBillingExhausted(status, errorText, providerId)) {
    const { applied, billingLock } = await mutateBillingLockUnscoped(connectionId, (live) => {
      if (!canBillingLock(live) || getBillingLock(live)) return null;
      // Floor against the live previous generation inside the transaction:
      // same-millisecond re-locks must still strictly increase it.
      const generation = Math.max(Date.now(), (live.billingLockGeneration || 0) + 1);
      return {
        billingLock: buildBillingLock(status, errorText, generation),
        billingLockGeneration: generation,
      };
    });
    if (applied) {
      const name = conn.displayName || conn.name || conn.email || connectionId.slice(0, 8);
      log.warn(
        "AUTH",
        `${name} billing-locked [${status}] ${billingLock?.code ?? ""} — next probe ${billingLock?.nextProbeAt}`,
      );
    }
    return { shouldFallback: true, cooldownMs: 0 };
  }

  // GitHub premium-request exhaustion is account-wide until the next UTC month.
  const githubResetAtMs = githubMonthlyResetMs(status, errorText, provider);

  // Provider-specific precise cooldown (e.g. codex usage_limit_reached resets_at) overrides backoff
  let shouldFallback, cooldownMs, newBackoffLevel;
  // YAN-1049: quota-reset locks carry ownership metadata so a positive usage
  // poll can release them early; other locks (401/404/5xx/...) get none.
  let quotaWindow;
  let quotaOwned = false;
  if (githubResetAtMs) {
    shouldFallback = true;
    cooldownMs = githubResetAtMs - Date.now();
    newBackoffLevel = 0;
    quotaOwned = true;
    // Premium requests only: chat/completions readings never release this lock.
    quotaWindow = `${QUOTA_KEY_WINDOW_PREFIX}premium_interactions`;
  } else if (resetsAtMs && resetsAtMs > Date.now()) {
    shouldFallback = true;
    // YAN-1048: honour the provider-reported reset (Codex weekly windows are
    // days out) up to providerResetCapMs; a positive poll releases it sooner.
    // Antigravity quota API provides exact per-model resetAt. Do not truncate it.
    const capMs = getActiveReliabilityPolicy().cooldowns.providerResetCapMs;
    cooldownMs =
      resolveProviderId(provider) === "antigravity"
        ? resetsAtMs - Date.now()
        : Math.min(resetsAtMs - Date.now(), capMs);
    newBackoffLevel = 0;
    quotaOwned = true;
    quotaWindow = null;
  } else {
    ({ shouldFallback, cooldownMs, newBackoffLevel } = checkFallbackError(
      status,
      errorText,
      backoffLevel,
      null,
      providerId,
    ));
  }
  if (!shouldFallback) return { shouldFallback: false, cooldownMs: 0 };

  const reason = typeof errorText === "string" ? errorText.slice(0, 200) : "Provider error";
  const lockUpdate = buildModelLockUpdate(githubResetAtMs ? null : model, cooldownMs);
  const lockKey = Object.keys(lockUpdate)[0];
  const metaKey = getModelLockMetaKey(lockKey);
  const healthPatch = {
    testStatus: "unavailable",
    lastError: reason,
    errorCode: status,
    lastErrorAt: new Date().toISOString(),
    backoffLevel: newBackoffLevel ?? backoffLevel,
  };

  // Decide the ownership metadata against the LIVE row inside the transaction:
  // a non-quota lock written over a quota lock must drop its metadata even when
  // `conn` (read earlier, outside any transaction) is stale or missing, and a
  // quota lock takes its generation from the live previous one.
  await mutateProviderConnectionUnscoped(connectionId, (live) => {
    const meta = quotaOwned
      ? { [metaKey]: buildQuotaLockMeta(quotaWindow, live[metaKey]) }
      : live[metaKey]
        ? { [metaKey]: null }
        : {};
    return { ...lockUpdate, ...meta, ...healthPatch };
  });

  const connName = conn?.displayName || conn?.name || conn?.email || connectionId.slice(0, 8);
  log.warn(
    "AUTH",
    `${connName} locked ${lockKey} for ${Math.round(cooldownMs / 1000)}s [${status}]`,
  );

  if (provider && status && reason) {
    console.error(`❌ ${provider} [${status}]: ${reason}`);
  }

  return { shouldFallback: true, cooldownMs };
}

/**
 * Clear account error status on successful request.
 * - Clears modelLock_${model} (the model that just succeeded)
 * - Lazy-cleans any other expired modelLock_* keys
 * - Resets error state only if no active locks remain
 * @param {string} connectionId
 * @param {object} currentConnection - credentials object (has _connection) or raw connection
 * @param {string|null} model - model that succeeded
 */
export async function clearAccountError(connectionId, currentConnection, model = null) {
  if (!connectionId || connectionId === "noauth") return;
  // YAN-369: a grantee's success never rewrites the owner's health state.
  if (currentConnection?.grantId) return;
  const conn = currentConnection._connection || currentConnection;
  const now = Date.now();
  const allLockKeys = Object.keys(conn).filter((k) => k.startsWith("modelLock_"));

  if (!conn.testStatus && !conn.lastError && allLockKeys.length === 0) return;

  // Keys to clear: current model's lock + all expired locks
  const keysToClear = allLockKeys.filter((k) => {
    if (model && k === `modelLock_${model}`) return true; // succeeded model
    if (model && k === "modelLock___all") return true; // account-level lock
    const expiry = conn[k];
    return expiry && new Date(expiry).getTime() <= now; // expired
  });

  if (keysToClear.length === 0 && conn.testStatus !== "unavailable" && !conn.lastError) return;

  // Captured snapshot of what this success may clear: each lock's value and,
  // for quota-owned locks, its metadata generation.
  const captured = keysToClear.map((k) => {
    const meta = conn[getModelLockMetaKey(k)];
    return { key: k, value: conn[k], generation: isQuotaLockMeta(meta) ? meta.generation : null };
  });

  // Decide against the live row inside the transaction: a lock written on the
  // same key after the snapshot (newer value or newer quota generation) survives.
  await mutateProviderConnectionUnscoped(connectionId, (live) => {
    const patch = {};
    const cleared = [];
    for (const { key, value, generation } of captured) {
      if (live[key] !== value) continue;
      const metaKey = getModelLockMetaKey(key);
      const liveMeta = live[metaKey];
      const liveGeneration = isQuotaLockMeta(liveMeta) ? liveMeta.generation : null;
      if (liveGeneration !== generation) continue;
      if (live[key] !== undefined && live[key] !== null) patch[key] = null;
      if (liveMeta) patch[metaKey] = null;
      cleared.push(key);
    }
    const liveNow = Date.now();
    const remainingActive = Object.keys(live).some(
      (k) =>
        k.startsWith("modelLock_") &&
        !cleared.includes(k) &&
        live[k] &&
        new Date(live[k]).getTime() > liveNow,
    );
    // Only reset error state if no active locks remain on the live row.
    if (!remainingActive) {
      Object.assign(patch, {
        testStatus: "active",
        lastError: null,
        errorCode: null,
        lastErrorAt: null,
        backoffLevel: 0,
      });
    }
    return Object.keys(patch).length > 0 ? patch : null;
  });
}

/**
 * Extract client API key (Bearer -> x-api-key -> x-goog-api-key -> ?key=).
 */
export function extractApiKey(request) {
  return extractClientApiKey(request);
}

/**
 * Validate API key (optional - for local use can skip)
 */
export async function isValidApiKey(apiKey) {
  if (!apiKey) return false;
  return await validateApiKey(apiKey);
}
