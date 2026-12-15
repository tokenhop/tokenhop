// YAN-3414: opted-in GitHub accounts stay routable on paid overage once
// premium_interactions is exhausted. Off by default; a 402 "additional usage
// limit" still locks the account. Payloads follow the copilot_internal/user
// `quota_snapshots` shape and run through getGitHubUsage.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearQuotaSnapshots,
  getSnapshot,
  paidCreditAvailableFor,
} from "open-sse/services/quotaSnapshot.js";

const fetchMock = vi.hoisted(() => ({ payload: null }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(async () => ({ ok: true, json: async () => fetchMock.payload })),
}));

const MODEL = "claude-x";
const GITHUB_MONTHLY =
  "You've reached your additional usage limit for your plan. Go to GitHub settings for details.";

let db;
let auth;
let sync;
let getGitHubUsage;

/** copilot_internal/user payload; premium is spent unless `remaining` is set. */
function payload({ permitted, count = 0, remaining = 0 } = {}) {
  const unlimited = { entitlement: 0, remaining: 0, unlimited: true, overage_permitted: false };
  return {
    copilot_plan: "individual_pro",
    quota_reset_date: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    quota_snapshots: {
      chat: unlimited,
      completions: unlimited,
      premium_interactions: {
        entitlement: 300,
        remaining,
        unlimited: false,
        overage_count: count,
        ...(permitted === undefined ? {} : { overage_permitted: permitted }),
      },
    },
  };
}

beforeAll(async () => {
  db = await import("@/lib/db/index.js");
  await db.initDb();
  auth = await import("../../src/sse/services/auth.js");
  sync = await import("../../src/sse/services/quotaSnapshotSync.js");
  ({ getGitHubUsage } = await import("../../open-sse/services/usage/github.js"));
}, 30000); // first auth.js import pulls the real module graph

beforeEach(async () => {
  clearQuotaSnapshots();
  auth.resetAccountSelection();
  for (const conn of await db.getProviderConnectionsUnscoped({ provider: "github" })) {
    await db.deleteProviderConnectionUnscoped(conn.id);
  }
});

let seq = 0;
async function githubConn(optedIn) {
  seq += 1;
  return db.createProviderConnectionUnscoped({
    provider: "github",
    authType: "oauth",
    email: `gh-paid-${seq}@example.com`,
    accessToken: `tok-${seq}`,
    ...(optedIn ? { providerSpecificData: { paidCreditFallback: true } } : {}),
  });
}

async function poll(conn, body, probeStartedAt = Date.now()) {
  fetchMock.payload = body;
  const usage = await getGitHubUsage("gh-token", {});
  return sync.recordUsageSnapshot({
    connectionId: conn.id,
    provider: "github",
    usage,
    probeStartedAt,
  });
}

const route = () => auth.getProviderCredentials("github", null, MODEL);

describe("paidCreditAvailableFor github", () => {
  it("reads overagePermitted, not the remaining share", () => {
    const premium = (extra) => ({ premium_interactions: { used: 300, total: 300, ...extra } });
    expect(paidCreditAvailableFor("github", premium({ overagePermitted: true }))).toBe(true);
    expect(paidCreditAvailableFor("github", premium({ overagePermitted: false }))).toBe(false);
    expect(paidCreditAvailableFor("github", premium({ overagePermitted: "true" }))).toBe(false);
    expect(paidCreditAvailableFor("github", premium({ used: 10 }))).toBe(false);
  });

  it("ignores overage on other rows and keeps a failed probe unknown", () => {
    expect(paidCreditAvailableFor("github", { chat: { overagePermitted: true } })).toBe(false);
    expect(paidCreditAvailableFor("github", {})).toBeUndefined();
  });
});

describe("GitHub routing with the premium entitlement exhausted", () => {
  it("routes an opted-in account while overage is permitted, keeping the window at 100%", async () => {
    const conn = await githubConn(true);
    const snapshot = await poll(conn, payload({ permitted: true, count: 5 }));
    expect(snapshot.windows).toEqual([expect.objectContaining({ kind: "month", usedFraction: 1 })]);
    await expect(route()).resolves.toMatchObject({ connectionId: conn.id });
  });

  it("skips an account that did not opt in, even with overage permitted", async () => {
    const conn = await githubConn(false);
    await poll(conn, payload({ permitted: true }));
    expect(getSnapshot(conn.id).paidCreditAvailable).toBe(true);
    await expect(route()).resolves.toMatchObject({ allRateLimited: true });
  });

  it.each([
    ["forbidden", false],
    ["not reported", undefined],
  ])("skips an opted-in account when overage is %s", async (_label, permitted) => {
    const conn = await githubConn(true);
    await poll(conn, payload({ permitted }));
    await expect(route()).resolves.toMatchObject({ allRateLimited: true });
  });

  it("stops routing once a later poll shows overage turned off", async () => {
    const conn = await githubConn(true);
    await poll(conn, payload({ permitted: true }));
    await poll(conn, payload({ permitted: false }));
    await expect(route()).resolves.toMatchObject({ allRateLimited: true });
  });

  it("uses an account with included quota before paid overage", async () => {
    const paid = await githubConn(true);
    const included = await githubConn(false);
    await poll(paid, payload({ permitted: true }));
    await poll(included, payload({ permitted: false, remaining: 100 }));
    await expect(route()).resolves.toMatchObject({ connectionId: included.id });
  });
});

describe("GitHub 402 on an opted-in account", () => {
  it("locks the account until a poll shows the overage changed", async () => {
    const conn = await githubConn(true);
    await poll(conn, payload({ permitted: true, count: 40 }));
    await auth.markAccountUnavailable(conn.id, 402, GITHUB_MONTHLY, "github", MODEL);
    await expect(route()).resolves.toMatchObject({ allRateLimited: true });

    const { lockedAt } = (await db.getProviderConnectionByIdUnscoped(conn.id)).modelLockMeta___all;
    // Baseline, then an unchanged poll: still locked although overage is permitted.
    await poll(conn, payload({ permitted: true, count: 40 }), lockedAt + 1);
    await poll(conn, payload({ permitted: true, count: 40 }), lockedAt + 2);
    await expect(route()).resolves.toMatchObject({ allRateLimited: true });

    await poll(conn, payload({ permitted: true, count: 41 }), lockedAt + 3);
    await expect(route()).resolves.toMatchObject({ connectionId: conn.id });
  });
});
