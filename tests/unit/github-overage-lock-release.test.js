// YAN-1794: the GitHub 402 "additional usage limit" lock names the premium
// entitlement window, which stays exhausted until the month boundary even after
// the overage budget is raised. Polls release it early only on an overage change
// past the baseline the first post-lock poll records. Payloads follow the
// copilot_internal/user `quota_snapshots` shape and run through getGitHubUsage.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => ({ payload: null }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(async () => ({
    ok: true,
    json: async () => fetchMock.payload,
  })),
}));

const scopeMock = vi.hoisted(() => ({ connections: null }));
vi.mock("@/lib/users/workspaceScope.js", () => ({
  scopedConnections: async (_request, _capability, filter) => ({
    scope: null,
    connections: await scopeMock.connections(filter),
  }),
}));

let db;
let auth;
let sync;
let release;
let getGitHubUsage;

const GITHUB_MONTHLY =
  "You've reached your additional usage limit for your plan. Go to GitHub settings for details.";
const LOCK = "modelLock___all";
const META = "modelLockMeta___all";

/** copilot_internal/user payload with the premium entitlement spent. */
function payload({ permitted, count, remaining = 0 } = {}) {
  const unlimited = (id) => ({
    entitlement: 0,
    overage_count: 0,
    overage_permitted: false,
    percent_remaining: 100,
    quota_id: id,
    quota_remaining: 0,
    remaining: 0,
    unlimited: true,
    timestamp_utc: "2026-12-14T10:00:00.000Z",
  });
  const premium = {
    entitlement: 300,
    percent_remaining: (remaining / 300) * 100,
    quota_id: "premium_interactions",
    quota_remaining: remaining,
    remaining,
    unlimited: false,
    timestamp_utc: "2026-12-14T10:00:00.000Z",
  };
  if (permitted !== undefined) premium.overage_permitted = permitted;
  if (count !== undefined) premium.overage_count = count;
  return {
    copilot_plan: "individual_pro",
    quota_reset_date: "2027-01-01",
    quota_snapshots: {
      chat: unlimited("chat"),
      completions: unlimited("completions"),
      premium_interactions: premium,
    },
  };
}

beforeAll(async () => {
  db = await import("@/lib/db/index.js");
  await db.initDb();
  scopeMock.connections = (filter) => db.getProviderConnectionsUnscoped(filter);
  auth = await import("../../src/sse/services/auth.js");
  sync = await import("../../src/sse/services/quotaSnapshotSync.js");
  release = await import("../../src/sse/services/quotaLockRelease.js");
  ({ getGitHubUsage } = await import("../../open-sse/services/usage/github.js"));
}, 30000); // first auth.js import pulls the real module graph

afterAll(() => {
  vi.restoreAllMocks();
});

let seq = 0;
async function lockedGithubConn() {
  seq += 1;
  const conn = await db.createProviderConnectionUnscoped({
    provider: "github",
    authType: "oauth",
    email: `gh-overage-${seq}@example.com`,
    accessToken: `tok-${seq}`,
  });
  await auth.markAccountUnavailable(conn.id, 402, GITHUB_MONTHLY, "github", "claude-x");
  const locked = await db.getProviderConnectionByIdUnscoped(conn.id);
  expect(locked[LOCK]).toBeTruthy();
  expect(locked[META]).toMatchObject({ window: "quota:premium_interactions" });
  return locked;
}

const row = (id) => db.getProviderConnectionByIdUnscoped(id);

async function poll(conn, body, offsetMs) {
  fetchMock.payload = body;
  const usage = await getGitHubUsage("gh-token", {});
  await sync.recordUsageSnapshot({
    connectionId: conn.id,
    provider: "github",
    usage,
    probeStartedAt: conn[META].lockedAt + offsetMs,
  });
  return row(conn.id);
}

describe("GitHub usage overage fields", () => {
  it("surfaces overage_permitted and overage_count on premium_interactions", async () => {
    fetchMock.payload = payload({ permitted: true, count: 12 });
    const usage = await getGitHubUsage("gh-token", {});
    expect(usage.quotas.premium_interactions).toMatchObject({
      used: 300,
      total: 300,
      overagePermitted: true,
      overageCount: 12,
    });
  });

  it("omits the overage fields when the payload carries none", async () => {
    fetchMock.payload = payload();
    const usage = await getGitHubUsage("gh-token", {});
    expect(usage.quotas.premium_interactions).not.toHaveProperty("overagePermitted");
    expect(usage.quotas.premium_interactions).not.toHaveProperty("overageCount");
  });
});

describe("GitHub 402 overage lock release", () => {
  it("records a baseline on the first post-lock poll without releasing", async () => {
    const conn = await lockedGithubConn();
    const after = await poll(conn, payload({ permitted: true, count: 40 }), 1);
    expect(after[LOCK]).toBe(conn[LOCK]);
    expect(after[META]).toMatchObject({
      generation: conn[META].generation,
      overage: { overagePermitted: true, overageCount: 40, observedAt: conn[META].lockedAt + 1 },
    });
  });

  it("ignores an older overlapping poll that lands after a newer baseline", async () => {
    const conn = await lockedGithubConn();
    // The newer poll (started at +2) records its baseline first...
    await poll(conn, payload({ permitted: false, count: 40 }), 2);
    // ...then an older poll (started at +1) finishes with a permitted reading.
    const after = await poll(conn, payload({ permitted: true, count: 41 }), 1);
    expect(after[LOCK]).toBe(conn[LOCK]);
    expect(after[META].overage).toMatchObject({ overagePermitted: false, overageCount: 40 });
  });

  it("ignores a poll that started at the same time as the baseline poll", async () => {
    const conn = await lockedGithubConn();
    await poll(conn, payload({ permitted: false, count: 40 }), 2);
    const after = await poll(conn, payload({ permitted: true, count: 41 }), 2);
    expect(after[LOCK]).toBe(conn[LOCK]);
  });

  it("releases once overage turns permitted after the baseline", async () => {
    const conn = await lockedGithubConn();
    await poll(conn, payload({ permitted: false, count: 40 }), 1);
    const after = await poll(conn, payload({ permitted: true, count: 40 }), 2);
    expect(after[LOCK] ?? null).toBeNull();
    expect(after[META] ?? null).toBeNull();
    expect(after.testStatus).toBe("active");
  });

  it("releases once the overage count grows past the baseline", async () => {
    const conn = await lockedGithubConn();
    await poll(conn, payload({ permitted: true, count: 40 }), 1);
    const after = await poll(conn, payload({ permitted: true, count: 41 }), 2);
    expect(after[LOCK] ?? null).toBeNull();
  });

  it("keeps the lock while the overage reading is unchanged", async () => {
    const conn = await lockedGithubConn();
    await poll(conn, payload({ permitted: true, count: 40 }), 1);
    const after = await poll(conn, payload({ permitted: true, count: 40 }), 2);
    expect(after[LOCK]).toBe(conn[LOCK]);
  });

  it("keeps the lock when overage stays forbidden", async () => {
    const conn = await lockedGithubConn();
    await poll(conn, payload({ permitted: false, count: 0 }), 1);
    const after = await poll(conn, payload({ permitted: false, count: 0 }), 2);
    expect(after[LOCK]).toBe(conn[LOCK]);
  });

  it("keeps the lock and records nothing when the payload has no overage fields", async () => {
    const conn = await lockedGithubConn();
    const after = await poll(conn, payload(), 1);
    expect(after[LOCK]).toBe(conn[LOCK]);
    expect(after[META]).not.toHaveProperty("overage");
  });

  it("ignores a poll that started before the lock", async () => {
    const conn = await lockedGithubConn();
    const after = await poll(conn, payload({ permitted: true, count: 40 }), -1);
    expect(after[META]).not.toHaveProperty("overage");
  });

  it("a re-lock drops the old baseline so a stale one never releases it", async () => {
    const conn = await lockedGithubConn();
    await poll(conn, payload({ permitted: false, count: 40 }), 1);
    await auth.markAccountUnavailable(conn.id, 402, GITHUB_MONTHLY, "github", "claude-x");
    const relocked = await row(conn.id);
    expect(relocked[META].generation).toBeGreaterThan(conn[META].generation);
    expect(relocked[META]).not.toHaveProperty("overage");
    const after = await poll(relocked, payload({ permitted: true, count: 40 }), 1);
    expect(after[LOCK]).toBe(relocked[LOCK]);
  });

  it("still releases on premium entitlement headroom without overage fields", async () => {
    const conn = await lockedGithubConn();
    const after = await poll(conn, payload({ remaining: 120 }), 1);
    expect(after[LOCK] ?? null).toBeNull();
  });
});

describe("planOverageLockRelease", () => {
  const lockedAt = 1_000;
  const base = {
    provider: "github",
    [LOCK]: "2099-01-01T00:00:00.000Z",
    [META]: {
      reason: "quota_reset",
      window: "quota:premium_interactions",
      lockedAt,
      generation: lockedAt,
    },
  };

  it("ignores locks on other windows", () => {
    const conn = { ...base, [META]: { ...base[META], window: null } };
    const plan = release.planOverageLockRelease(conn, lockedAt + 1, {
      permitted: true,
      count: 1,
    });
    expect(plan).toEqual({ release: [], baseline: [] });
  });

  it("plans nothing without an overage reading", () => {
    expect(release.planOverageLockRelease(base, lockedAt + 1, null)).toEqual({
      release: [],
      baseline: [],
    });
  });
});
