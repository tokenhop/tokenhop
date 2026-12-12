// YAN-2449: per-connection opt-in (off by default) to keep a grok-cli account
// routable on paid/prepaid credit after an included window is exhausted.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  allowsPaidCreditFallback,
  clearQuotaSnapshots,
  getExhaustedUntil,
  getSnapshot,
  paidCreditAvailableFor,
  recordHeaderWindows,
  recordProbeWindows,
} from "open-sse/services/quotaSnapshot.js";

const mocks = vi.hoisted(() => ({
  getProviderConnectionsUnscoped: vi.fn(),
  getSettings: vi.fn(),
  updateProviderConnectionUnscoped: vi.fn(),
}));

vi.mock("@/lib/db/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getProviderConnectionsUnscoped: mocks.getProviderConnectionsUnscoped,
  getSettings: mocks.getSettings,
  getProxyPools: vi.fn(),
  validateApiKey: vi.fn(),
  updateProviderConnectionUnscoped: mocks.updateProviderConnectionUnscoped,
  getEffectivePreferences: mocks.getSettings,
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
  pickProxyPoolId: vi.fn(),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: {},
  resolveProviderId: (provider) => provider,
}));
vi.mock("@/sse/utils/logger.js", () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock("@/lib/quota/forecastStore.js", () => ({ recordQuotaSample: vi.fn() }));
vi.mock("@/lib/db/repos/quotaHistoryRepo.js", () => ({
  recordQuotaHistorySamplesUnscoped: vi.fn(async () => {}),
}));

const { getProviderCredentials, resetAccountSelection } = await import("@/sse/services/auth.js");
const { selectWeightedConnection } = await import("@/sse/services/accountSelection.js");
const { recordUsageSnapshot } = await import("@/sse/services/quotaSnapshotSync.js");

const resetAt = () => new Date(Date.now() + 3_600_000).toISOString();
const MONTHLY_FULL = () => ({
  used: 100,
  total: 100,
  remainingPercentage: 0,
  resetAt: resetAt(),
  unlimited: false,
});
const PREPAID_LEFT = {
  used: 0,
  total: 25,
  remainingPercentage: 100,
  resetAt: null,
  unlimited: false,
};
const ON_DEMAND_SPENT = () => ({
  used: 10,
  total: 10,
  remainingPercentage: 0,
  resetAt: resetAt(),
  unlimited: false,
});

describe("paidCreditAvailableFor", () => {
  it("is true when a grok-cli paid or prepaid row has credit left", () => {
    expect(paidCreditAvailableFor("grok-cli", { Prepaid: PREPAID_LEFT })).toBe(true);
    expect(paidCreditAvailableFor("grok-cli", { "On-demand": { used: 2, total: 10 } })).toBe(true);
  });

  it("does not count a Credits row, which can hold included credit", () => {
    expect(
      paidCreditAvailableFor("grok-cli", {
        "Weekly SuperGrok": MONTHLY_FULL(),
        Credits: { remainingPercentage: 40, total: 5 },
      }),
    ).toBe(false);
  });

  it("is false when paid rows are spent, zero-total, or absent", () => {
    expect(paidCreditAvailableFor("grok-cli", { "On-demand": ON_DEMAND_SPENT() })).toBe(false);
    expect(
      paidCreditAvailableFor("grok-cli", {
        "On-demand": { used: 0, total: 0, remainingPercentage: 0, unlimited: true },
      }),
    ).toBe(false);
    expect(paidCreditAvailableFor("grok-cli", { "Monthly included": MONTHLY_FULL() })).toBe(false);
  });

  it("is undefined for an error-only probe with no quota rows", () => {
    expect(paidCreditAvailableFor("grok-cli", null)).toBeUndefined();
    expect(paidCreditAvailableFor("grok-cli", {})).toBeUndefined();
  });

  it("is undefined for providers without paid-credit rows", () => {
    expect(paidCreditAvailableFor("claude", { Prepaid: PREPAID_LEFT })).toBeUndefined();
  });
});

describe("allowsPaidCreditFallback", () => {
  const snapshot = { provider: "grok-cli", windows: [], paidCreditAvailable: true };

  it("is off by default", () => {
    expect(allowsPaidCreditFallback({ id: "a" }, snapshot)).toBe(false);
    expect(allowsPaidCreditFallback({ providerSpecificData: {} }, snapshot)).toBe(false);
    expect(
      allowsPaidCreditFallback({ providerSpecificData: { paidCreditFallback: "true" } }, snapshot),
    ).toBe(false);
  });

  it("needs the opt-in, paid credit left, and a supported provider", () => {
    const optedIn = { providerSpecificData: { paidCreditFallback: true } };
    expect(allowsPaidCreditFallback(optedIn, snapshot)).toBe(true);
    expect(allowsPaidCreditFallback(optedIn, { ...snapshot, paidCreditAvailable: false })).toBe(
      false,
    );
    expect(allowsPaidCreditFallback(optedIn, { provider: "grok-cli", windows: [] })).toBe(false);
    expect(allowsPaidCreditFallback(optedIn, { ...snapshot, provider: "claude" })).toBe(false);
    expect(allowsPaidCreditFallback(optedIn, null)).toBe(false);
  });
});

describe("grok-cli snapshot with exhausted included window and paid credit left", () => {
  beforeEach(() => clearQuotaSnapshots());

  it("keeps the exact month value for display and records paid credit separately", async () => {
    const snapshot = await recordUsageSnapshot({
      connectionId: "grok-paid",
      provider: "grok-cli",
      usage: { quotas: { "Monthly included": MONTHLY_FULL(), Prepaid: PREPAID_LEFT } },
    });

    expect(snapshot.windows).toEqual([
      expect.objectContaining({ kind: "month", usedFraction: 1, used: 100, limit: 100 }),
    ]);
    expect(snapshot.paidCreditAvailable).toBe(true);
    // Exhaustion itself is unchanged; only opted-in routing ignores it.
    expect(getExhaustedUntil(snapshot, "grok-4", snapshot.updatedAt)).toBeGreaterThan(
      snapshot.updatedAt,
    );
  });

  it("records no paid credit when on-demand is spent", async () => {
    const snapshot = await recordUsageSnapshot({
      connectionId: "grok-dry",
      provider: "grok-cli",
      usage: { quotas: { "Monthly included": MONTHLY_FULL(), "On-demand": ON_DEMAND_SPENT() } },
    });
    expect(snapshot.paidCreditAvailable).toBe(false);
  });

  it("never adds the flag to other providers' snapshots", async () => {
    const snapshot = await recordUsageSnapshot({
      connectionId: "claude-1",
      provider: "claude",
      usage: { quotas: { "session (5h)": { remainingPercentage: 0, resetAt: resetAt() } } },
    });
    expect(snapshot).not.toHaveProperty("paidCreditAvailable");
  });

  it("records a top-up from a paid-only probe without refreshing the included window", async () => {
    const first = await recordUsageSnapshot({
      connectionId: "grok-topup",
      provider: "grok-cli",
      usage: { quotas: { "Weekly SuperGrok": MONTHLY_FULL(), "On-demand": ON_DEMAND_SPENT() } },
    });
    expect(first.paidCreditAvailable).toBe(false);

    const after = await recordUsageSnapshot({
      connectionId: "grok-topup",
      provider: "grok-cli",
      usage: { quotas: { Prepaid: PREPAID_LEFT } },
    });
    expect(after.paidCreditAvailable).toBe(true);
    expect(after.updatedAt).toBe(first.updatedAt);
    expect(after.windows).toEqual(first.windows);
  });

  it("keeps the last flag when a probe fails with no quota rows", async () => {
    await recordUsageSnapshot({
      connectionId: "grok-503",
      provider: "grok-cli",
      usage: { quotas: { "Monthly included": MONTHLY_FULL(), Prepaid: PREPAID_LEFT } },
    });
    const after = await recordUsageSnapshot({
      connectionId: "grok-503",
      provider: "grok-cli",
      usage: { message: "Grok billing API unavailable" },
    });
    expect(after.paidCreditAvailable).toBe(true);
  });

  it("keeps the probe's flag across header records and replaces it on the next probe", () => {
    recordProbeWindows("g", "grok-cli", [{ kind: "month", usedFraction: 1 }], {
      paidCreditAvailable: true,
    });
    recordHeaderWindows("g", "grok-cli", [{ kind: "7d", usedFraction: 0.5 }]);
    expect(getSnapshot("g").paidCreditAvailable).toBe(true);
    recordProbeWindows("g", "grok-cli", [{ kind: "month", usedFraction: 1 }], {
      paidCreditAvailable: false,
    });
    expect(getSnapshot("g").paidCreditAvailable).toBe(false);
  });
});

describe("getProviderCredentials paid-credit fallback", () => {
  const exhaust = (id, paidCreditAvailable) =>
    recordProbeWindows(id, "grok-cli", [{ kind: "month", usedFraction: 1, resetsAt: resetAt() }], {
      paidCreditAvailable,
    });
  const credentialsFor = async (psd) => {
    mocks.getProviderConnectionsUnscoped.mockResolvedValue([
      { id: "dry", provider: "grok-cli", providerSpecificData: psd },
    ]);
    return getProviderCredentials("grok-cli", null, "grok-4");
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clearQuotaSnapshots();
    resetAccountSelection();
    mocks.getSettings.mockResolvedValue({});
  });

  it("skips an exhausted account that did not opt in, even with paid credit left", async () => {
    exhaust("dry", true);
    const result = await credentialsFor(undefined);
    expect(result?.connectionId).not.toBe("dry");
  });

  it("routes an opted-in exhausted account that has paid credit left", async () => {
    exhaust("dry", true);
    await expect(credentialsFor({ paidCreditFallback: true })).resolves.toMatchObject({
      connectionId: "dry",
    });
  });

  it("skips an opted-in exhausted account with no paid credit left", async () => {
    exhaust("dry", false);
    const result = await credentialsFor({ paidCreditFallback: true });
    expect(result?.connectionId).not.toBe("dry");
  });
});

describe("weighted selection with a paid-credit fallback account", () => {
  const NOW = Date.now();
  const month = (usedFraction) => ({
    provider: "grok-cli",
    windows: [
      {
        kind: "month",
        usedFraction,
        observedAt: NOW,
        resetsAt: NOW + 3_600_000,
        source: "probe",
      },
    ],
    paidCreditAvailable: true,
  });
  const paid = {
    id: "paid",
    provider: "grok-cli",
    providerSpecificData: { paidCreditFallback: true },
  };
  const pick = (connections, snapshots) =>
    selectWeightedConnection({
      connections,
      provider: "grok-cli",
      model: "grok-4",
      stickyLimit: 1,
      getSnapshot: (id) => snapshots[id] ?? null,
      now: NOW,
    }).connection?.id;

  it("prefers an account with included quota left, even below the weight floor", () => {
    const snapshots = { paid: month(1), low: month(0.96) };
    for (let i = 0; i < 5; i++) {
      expect(pick([paid, { id: "low", provider: "grok-cli" }], snapshots)).toBe("low");
    }
  });

  it("uses the paid-credit account once every included window is exhausted", () => {
    expect(pick([paid], { paid: month(1) })).toBe("paid");
  });
});

// YAN-3372: free quota first under every strategy; the opt-in only makes an
// exhausted account eligible once no account with included quota is left.
describe("getProviderCredentials prefers included quota over paid credit", () => {
  const exhaust = (id) =>
    recordProbeWindows(id, "grok-cli", [{ kind: "month", usedFraction: 1, resetsAt: resetAt() }], {
      paidCreditAvailable: true,
    });
  const paid = (id, extra = {}) => ({
    id,
    provider: "grok-cli",
    priority: 1,
    providerSpecificData: { paidCreditFallback: true },
    ...extra,
  });
  const free = (extra = {}) => ({ id: "free", provider: "grok-cli", priority: 2, ...extra });
  const pick = async (connections, strategy, preferred = null) => {
    mocks.getProviderConnectionsUnscoped.mockResolvedValue(connections);
    mocks.getSettings.mockResolvedValue(strategy ? { fallbackStrategy: strategy } : {});
    return (
      await getProviderCredentials("grok-cli", null, "grok-4", { preferredConnectionId: preferred })
    )?.connectionId;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clearQuotaSnapshots();
    resetAccountSelection();
    exhaust("paid");
  });

  it.each(["fill-first", "round-robin", "weighted"])(
    "%s picks the account with included quota before a higher-priority paid one",
    async (strategy) => {
      const recent = new Date().toISOString();
      for (let i = 0; i < 4; i++) {
        // round-robin: the paid account is the sticky current one and the least recent.
        const connections = [
          paid("paid", { lastUsedAt: recent, consecutiveUseCount: 0 }),
          free({ lastUsedAt: new Date(Date.now() - 60_000).toISOString() }),
        ];
        await expect(pick(connections, strategy)).resolves.toBe("free");
      }
    },
  );

  it.each(["fill-first", "round-robin", "weighted"])(
    "%s falls back to paid credit once no included quota is left",
    async (strategy) => {
      exhaust("free");
      await expect(pick([paid("paid"), free()], strategy)).resolves.toBe("paid");
    },
  );

  it("keeps preferring included quota after the exhausted window's re-probe cap", async () => {
    // An hour later the month window is still exhausted (resets tomorrow), but
    // getExhaustedUntil's 30-minute cap has expired.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      clearQuotaSnapshots();
      recordProbeWindows(
        "paid",
        "grok-cli",
        [
          {
            kind: "month",
            usedFraction: 1,
            resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
          },
        ],
        { paidCreditAvailable: true },
      );
      vi.setSystemTime(Date.now() + 3_600_000);
      expect(getExhaustedUntil(getSnapshot("paid"), "grok-4")).toBe(0);
      await expect(pick([paid("paid"), free()], "fill-first")).resolves.toBe("free");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an explicit connection pin on the paid-credit account", async () => {
    await expect(pick([paid("paid"), free()], "fill-first", "paid")).resolves.toBe("paid");
  });
});
