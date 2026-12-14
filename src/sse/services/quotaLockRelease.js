// YAN-1049: release quota-reset model locks once a usage poll shows headroom.
// Only locks carrying `modelLockMeta_<key>` ownership metadata (written by the
// quota-reset branches of markAccountUnavailable) are ever released here;
// 401/404/5xx/per-model locks have none and wait out their expiry. Never
// touches billingLock*, reauthRequired or isActive.
import {
  getProviderConnectionByIdUnscoped,
  mutateProviderConnectionUnscoped,
} from "@/lib/db/index.js";
import {
  MODEL_LOCK_ALL,
  MODEL_LOCK_META_PREFIX,
  MODEL_LOCK_PREFIX,
  QUOTA_KEY_WINDOW_PREFIX,
  getModelLockKeyForMeta,
  isQuotaLockMeta,
} from "open-sse/services/accountFallback.js";
import { getHeadroom, sanitizedWindowKind } from "open-sse/services/quotaSnapshot.js";
import * as log from "../utils/logger.js";

const HEALTH_RESET = {
  testStatus: "active",
  lastError: null,
  errorCode: null,
  lastErrorAt: null,
  backoffLevel: 0,
};

// Only these providers' failures write quota-lock metadata (markAccountUnavailable):
// github 402 monthly and codex usage_limit_reached resets_at (executors/codex.js
// parseError). Polls for every other provider skip the row read entirely.
const QUOTA_LOCK_PROVIDERS = new Set(["github", "codex"]);

function lockModel(lockKey) {
  return lockKey === MODEL_LOCK_ALL ? "" : lockKey.slice(MODEL_LOCK_PREFIX.length);
}

function lockIsSet(connection, lockKey) {
  return typeof connection?.[lockKey] === "string" && connection[lockKey] !== "";
}

// No-window (provider-reset) locks: raw usage keys every poll must carry below
// 100% before the lock may release. Codex usage_limit_reached does not say which
// window ran out, so both the primary session and the secondary weekly window
// must be present and positive; a poll missing one proves nothing (fail safe).
const REQUIRED_RAW_KEYS = { codex: ["session", "weekly"] };
// Model-scoped window families: when the locked model belongs to one, the poll
// must carry a window of that family (kindForName: review_* → model:review,
// spark_session/weekly → model:spark-session/weekly).
const MODEL_WINDOW_FAMILIES = {
  codex: [
    { token: "review", matches: (kind) => kind === "model:review" },
    { token: "spark", matches: (kind) => kind.startsWith("model:spark-") },
  ],
};

function modelTokens(model) {
  return model
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Every window the provider defines for this model is present in the poll. */
function pollCoversModel(provider, model, windows, readings, requiredRawKeys) {
  for (const key of requiredRawKeys) {
    const used = readings?.get(key);
    if (!Number.isFinite(used) || !(used < 1)) return false;
  }
  const tokens = modelTokens(model);
  for (const family of MODEL_WINDOW_FAMILIES[provider] ?? []) {
    if (!tokens.includes(family.token)) continue;
    const present = windows.some((w) => family.matches(sanitizedWindowKind(w.kind)?.toLowerCase()));
    if (!present) return false;
  }
  return true;
}

/**
 * Does the poll show headroom for this lock?
 * - `quota:<key>` window: that raw usage key must be present with a usable
 *   reading below 100% (a merged window shared with other keys proves nothing);
 * - snapshot window kind: the poll must carry that kind below 100%;
 * - no window: every window the provider defines for the locked model must be
 *   present (pollCoversModel), and every applicable window below 100%.
 */
function pollShowsHeadroom(meta, lockKey, windows, readings, provider, requiredRawKeys) {
  if (meta.window?.startsWith(QUOTA_KEY_WINDOW_PREFIX)) {
    const used = readings?.get(meta.window.slice(QUOTA_KEY_WINDOW_PREFIX.length));
    return Number.isFinite(used) && used < 1;
  }
  if (meta.window) {
    const kind = sanitizedWindowKind(meta.window)?.toLowerCase();
    return windows.some(
      (w) => sanitizedWindowKind(w.kind)?.toLowerCase() === kind && w.usedFraction < 1,
    );
  }
  const model = lockModel(lockKey);
  if (!pollCoversModel(provider, model, windows, readings, requiredRawKeys)) return false;
  const binding = getHeadroom(provider, { windows }, model);
  return binding.source !== "static" && binding.headroom > 0;
}

/**
 * Plan which quota-owned locks a poll may release (pure; no DB access).
 * @param {object|null} connection row as read before the transaction
 * @param {Array<{kind: string, usedFraction: number}>} windows this poll's windows
 * @param {number|undefined} probeStartedAt epoch ms when the poll's fetch started
 * @param {Map<string, number|null>} [readings] raw usage quota key → used fraction
 * @param {string[]} [requiredRawKeys] main quota keys required when the lock names no window
 * @returns {Array<{ lockKey: string, metaKey: string, generation: number }>}
 */
export function planQuotaLockRelease(
  connection,
  windows,
  probeStartedAt,
  readings = new Map(),
  requiredRawKeys = REQUIRED_RAW_KEYS[connection?.provider] ?? [],
) {
  if (!connection || !Number.isFinite(probeStartedAt) || !Array.isArray(windows)) return [];
  const plan = [];
  for (const [metaKey, meta] of Object.entries(connection)) {
    if (!metaKey.startsWith(MODEL_LOCK_META_PREFIX) || !isQuotaLockMeta(meta)) continue;
    const lockKey = getModelLockKeyForMeta(metaKey);
    if (!lockIsSet(connection, lockKey)) continue;
    // A poll already in flight when the lock was written proves nothing.
    if (!(probeStartedAt > meta.lockedAt)) continue;
    if (!pollShowsHeadroom(meta, lockKey, windows, readings, connection.provider, requiredRawKeys))
      continue;
    plan.push({ lockKey, metaKey, generation: meta.generation });
  }
  return plan;
}

// YAN-1794: the GitHub 402 "additional usage limit" lock names the premium
// entitlement window, which stays at 100% until the month boundary even after
// the overage budget is raised. Its overage fields are the only early signal,
// and they say nothing on their own (overage may be permitted yet the budget
// spent), so the first poll after the lock records a baseline and a later poll
// releases only on a change past it: overage turning permitted, or the overage
// count growing (paid requests are being served again). Manual and background
// polls overlap, so a release needs a poll that started after the baseline's.
const OVERAGE_LOCK_WINDOW = `${QUOTA_KEY_WINDOW_PREFIX}premium_interactions`;

/**
 * Normalized overage reading from a GitHub premium_interactions quota.
 * @param {object|null|undefined} quota usage quota ({ overagePermitted, overageCount })
 * @returns {{ permitted: boolean|null, count: number|null }|null} null when the poll carries none
 */
export function overageReadingFor(quota) {
  if (!quota || typeof quota !== "object") return null;
  const permitted = typeof quota.overagePermitted === "boolean" ? quota.overagePermitted : null;
  const count = Number.isFinite(quota.overageCount) ? quota.overageCount : null;
  return permitted === null && count === null ? null : { permitted, count };
}

function overageShowsRoom(baseline, now) {
  if (baseline.permitted === false && now.permitted === true) return true;
  return (
    Number.isFinite(baseline.count) && Number.isFinite(now.count) && now.count > baseline.count
  );
}

/**
 * Plan overage-based work for the premium-window locks (pure; no DB access).
 * @param {object|null} connection row as read before the transaction
 * @param {number|undefined} probeStartedAt epoch ms when the poll's fetch started
 * @param {{ permitted: boolean|null, count: number|null }|null} overage this poll's reading
 * @returns {{ release: Array<{ lockKey: string, metaKey: string, generation: number }>, baseline: Array<{ metaKey: string, generation: number }> }}
 */
export function planOverageLockRelease(connection, probeStartedAt, overage) {
  const plan = { release: [], baseline: [] };
  if (!connection || !overage || !Number.isFinite(probeStartedAt)) return plan;
  for (const [metaKey, meta] of Object.entries(connection)) {
    if (!metaKey.startsWith(MODEL_LOCK_META_PREFIX) || !isQuotaLockMeta(meta)) continue;
    if (meta.window !== OVERAGE_LOCK_WINDOW) continue;
    const lockKey = getModelLockKeyForMeta(metaKey);
    if (!lockIsSet(connection, lockKey)) continue;
    // A poll already in flight when the lock was written proves nothing.
    if (!(probeStartedAt > meta.lockedAt)) continue;
    const baseline = overageReadingFor(meta.overage);
    if (!baseline) plan.baseline.push({ metaKey, generation: meta.generation });
    else if (!(probeStartedAt > meta.overage.observedAt)) continue;
    else if (overageShowsRoom(baseline, overage)) {
      plan.release.push({ lockKey, metaKey, generation: meta.generation });
    }
  }
  return plan;
}

/**
 * Record the overage baseline on locks that have none, only while the live
 * metadata generation still equals the planned one.
 * @param {string} connectionId
 * @param {Array<{ metaKey: string, generation: number }>} baseline
 * @param {{ permitted: boolean|null, count: number|null }} overage
 * @param {number} observedAt epoch ms when the baseline poll's fetch started
 */
async function applyOverageBaseline(connectionId, baseline, overage, observedAt) {
  if (baseline.length === 0) return;
  await mutateProviderConnectionUnscoped(connectionId, (live) => {
    const patch = {};
    for (const { metaKey, generation } of baseline) {
      const meta = live[metaKey];
      if (!isQuotaLockMeta(meta) || meta.generation !== generation) continue;
      if (overageReadingFor(meta.overage)) continue;
      patch[metaKey] = {
        ...meta,
        overage: { overagePermitted: overage.permitted, overageCount: overage.count, observedAt },
      };
    }
    return Object.keys(patch).length > 0 ? patch : null;
  });
}

/** Health reset when no other active lock remains on a routing-failed row. */
function withHealthReset(live, clearedLockKeys, patch) {
  const now = Date.now();
  const otherActive = Object.keys(live).some(
    (k) =>
      k.startsWith(MODEL_LOCK_PREFIX) &&
      !clearedLockKeys.includes(k) &&
      lockIsSet(live, k) &&
      Date.parse(live[k]) > now,
  );
  return !otherActive && live.testStatus === "unavailable" ? { ...patch, ...HEALTH_RESET } : patch;
}

/**
 * Apply a release plan in one transaction: a lock is cleared only when its live
 * metadata generation still equals the planned one (a re-lock in between wins).
 * @param {string} connectionId
 * @param {Array<{ lockKey: string, metaKey: string, generation: number }>} plan
 * @returns {Promise<{ released: string[] }>}
 */
export async function applyQuotaLockRelease(connectionId, plan) {
  if (!connectionId || !Array.isArray(plan) || plan.length === 0) return { released: [] };
  let released = [];
  const { applied } = await mutateProviderConnectionUnscoped(connectionId, (live) => {
    const hits = plan.filter(({ metaKey, generation }) => {
      const meta = live[metaKey];
      return isQuotaLockMeta(meta) && meta.generation === generation;
    });
    if (hits.length === 0) return null;
    released = hits.map((h) => h.lockKey);
    const patch = {};
    for (const { lockKey, metaKey } of hits) {
      patch[lockKey] = null;
      patch[metaKey] = null;
    }
    return withHealthReset(live, released, patch);
  });
  return { released: applied ? released : [] };
}

/**
 * Poll hook (recordUsageSnapshot, probe source only). Never throws.
 * @param {object} input
 * @param {string} input.connectionId
 * @param {string} input.provider
 * @param {Array<object>} input.windows this poll's snapshot windows
 * @param {Map<string, number|null>} [input.readings] raw usage quota key → used fraction
 * @param {number} [input.probeStartedAt] epoch ms when the poll's fetch started
 * @param {boolean} [input.limitReached] provider says the limit is still reached
 * @param {{ permitted: boolean|null, count: number|null }|null} [input.overage] GitHub premium overage reading
 * @returns {Promise<string[]>} released lock keys
 */
export async function releaseQuotaLocksFromPoll({
  connectionId,
  provider,
  windows,
  readings = new Map(),
  probeStartedAt,
  limitReached = false,
  overage = null,
} = {}) {
  try {
    if (!connectionId || !QUOTA_LOCK_PROVIDERS.has(provider) || limitReached) return [];
    if (!Number.isFinite(probeStartedAt) || !Array.isArray(windows)) return [];
    const overageReading = provider === "github" ? overage : null;
    const headroom =
      windows.some((w) => w.usedFraction < 1) ||
      [...readings.values()].some((u) => Number.isFinite(u) && u < 1);
    if (!headroom && !overageReading) return [];
    // Pre-read outside the write transaction: the common no-op path never locks the row.
    const connection = await getProviderConnectionByIdUnscoped(connectionId);
    const headroomPlan = headroom
      ? planQuotaLockRelease(connection, windows, probeStartedAt, readings)
      : [];
    const overagePlan = planOverageLockRelease(connection, probeStartedAt, overageReading);
    const planned = new Set(headroomPlan.map((p) => p.metaKey));
    const plan = [...headroomPlan, ...overagePlan.release.filter((p) => !planned.has(p.metaKey))];
    const baseline = overagePlan.baseline.filter((b) => !planned.has(b.metaKey));
    if (baseline.length > 0) {
      await applyOverageBaseline(connectionId, baseline, overageReading, probeStartedAt);
    }
    if (plan.length === 0) return [];
    const { released } = await applyQuotaLockRelease(connectionId, plan);
    if (released.length > 0) {
      log.info(
        "QUOTA_LOCK",
        `${connectionId.slice(0, 8)} | released ${released.join(",")} on positive poll`,
      );
    }
    return released;
  } catch (error) {
    log.warn(
      "QUOTA_LOCK",
      `${String(connectionId).slice(0, 8)} | release failed: ${error?.message}`,
    );
    return [];
  }
}

/**
 * Clear pre-spend locks whose main Codex allowances show headroom after a reset.
 * The caller supplies readings from the main allowances only.
 * @param {string} connectionId
 * @param {{ before: number, windows: Array<{kind: string, usedFraction: number}>, readings: Map<string, number|null> }} opts
 * @returns {Promise<{ released: string[] }>}
 */
export async function clearQuotaOwnedLocks(connectionId, { before, windows, readings }) {
  if (!connectionId || windows.length === 0) return { released: [] };
  const connection = await getProviderConnectionByIdUnscoped(connectionId);
  if (connection?.provider !== "codex") return { released: [] };
  // Weekly-only accounts report the week as the primary window under "session".
  // A short primary or a reported secondary with unknown usage still needs both readings.
  const weeklyOnly =
    readings.has("session") &&
    !readings.has("weekly") &&
    windows.length === 1 &&
    windows[0].kind === "7d";
  const requiredRawKeys = weeklyOnly ? ["session"] : REQUIRED_RAW_KEYS.codex;
  const plan = planQuotaLockRelease(connection, windows, before, readings, requiredRawKeys).filter(
    ({ lockKey, metaKey }) => lockKey !== MODEL_LOCK_ALL || connection[metaKey].window,
  );
  return applyQuotaLockRelease(connectionId, plan);
}
