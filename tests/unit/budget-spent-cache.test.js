// YAN-1991: the budgets GET (Home budget tile, Usage > Budgets) reuses each
// budget's settled spend for BUDGET_SPENT_CACHE_TTL_MS instead of re-summing
// usageHistory on every load. Values must equal the uncached spentFor result
// (settled rows plus retention carry), and new settled usage shows after the TTL.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pin the TTL before the modules below evaluate, so an inherited
// BUDGET_SPENT_CACHE_TTL_MS (0 or a long value) can't change these tests.
const TTL_ENV = vi.hoisted(() => {
  const saved = process.env.BUDGET_SPENT_CACHE_TTL_MS;
  process.env.BUDGET_SPENT_CACHE_TTL_MS = "5000";
  return { saved };
});
import { getAdapter } from "@/lib/db/driver.js";
import { clearSpentCache, withSpent } from "@/lib/users/budgetRoutes.js";
import { spentFor } from "@/sse/services/budgetGuard.js";
import { BUDGET_SPENT_CACHE_TTL_MS } from "open-sse/config/runtimeConfig.js";
import { seedTenancy } from "../setup/tenancyHarness.js";

let WS; // a real workspace id (usageHistory.workspaceId is a foreign key)
const NOW = new Date("2026-03-10T12:00:00Z").getTime();

const budget = (over = {}) => ({
  id: "b-ws",
  workspaceId: WS,
  scopeType: "workspace",
  scopeId: WS,
  window: "month",
  limitUsd: 100,
  limitTokens: null,
  limitRequests: null,
  softLimitPct: null,
  ...over,
});

let db;

const settle = (cost, ts = "2026-03-09T10:00:00.000Z", meta = null) =>
  db.run(
    `INSERT INTO usageHistory(timestamp, provider, promptTokens, completionTokens, cost, status, meta, workspaceId)
     VALUES(?, 'openai', 10, 5, ?, 'success', ?, ?)`,
    [ts, cost, meta ? JSON.stringify(meta) : null, WS],
  );

/** Count the usageHistory sums run while `fn` executes. */
async function historySums(fn) {
  const realGet = db.get.bind(db);
  let n = 0;
  const spy = vi.spyOn(db, "get").mockImplementation((sql, params) => {
    if (/FROM usageHistory/.test(sql)) n++;
    return realGet(sql, params);
  });
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return n;
}

describe("budgets GET spent cache (YAN-1991)", () => {
  beforeEach(async () => {
    db = await getAdapter();
    WS ??= (await seedTenancy()).shared.id;
    db.exec("DELETE FROM usageHistory; DELETE FROM usageBudgetCarry");
    clearSpentCache();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(() => {
    if (TTL_ENV.saved === undefined) delete process.env.BUDGET_SPENT_CACHE_TTL_MS;
    else process.env.BUDGET_SPENT_CACHE_TTL_MS = TTL_ENV.saved;
  });

  it("uses the pinned TTL here", () => {
    expect(BUDGET_SPENT_CACHE_TTL_MS).toBe(5000);
  });

  it("defaults to 5 s with no override, and 0 disables it", async () => {
    const read = async (value) => {
      if (value === undefined) delete process.env.BUDGET_SPENT_CACHE_TTL_MS;
      else process.env.BUDGET_SPENT_CACHE_TTL_MS = value;
      vi.resetModules();
      return (await import("open-sse/config/runtimeConfig.js")).BUDGET_SPENT_CACHE_TTL_MS;
    };
    try {
      expect(await read(undefined)).toBe(5000);
      expect(await read("0")).toBe(0);
    } finally {
      process.env.BUDGET_SPENT_CACHE_TTL_MS = "5000";
    }
  });

  it("equals the uncached spentFor result, with settled and carry rows", async () => {
    settle(2, undefined, { notional: true });
    settle(3);
    settle(50, "2026-02-20T10:00:00.000Z"); // prior window: never counted
    db.run(
      `INSERT INTO usageBudgetCarry(day, workspaceId, usd, tokens, requests, notionalUsd) VALUES(?, ?, ?, ?, ?, ?)`,
      ["2026-03-02", WS, 4, 40, 2, 1],
    );
    const b = budget();
    const [first] = await withSpent([b]);
    const expected = spentFor(db, b, NOW);
    expect(expected).toEqual({ usd: 9, tokens: 70, requests: 4, notionalUsd: 3 });
    expect(first.spent).toEqual(expected);
    const [second] = await withSpent([b]);
    expect(second.spent).toEqual(expected);
  });

  it("repeated GETs inside the TTL run no usageHistory sum", async () => {
    settle(1);
    const rows = [budget(), budget({ id: "b-ws-day", window: "day" })];
    expect(await historySums(() => withSpent(rows))).toBe(2);
    vi.setSystemTime(NOW + BUDGET_SPENT_CACHE_TTL_MS - 1);
    expect(await historySums(() => withSpent(rows))).toBe(0);
  });

  it("a new settled request is reflected once the TTL passes", async () => {
    settle(1);
    const b = budget();
    expect((await withSpent([b]))[0].spent.usd).toBe(1);
    settle(5);
    // Inside the TTL the cached figure stands.
    expect((await withSpent([b]))[0].spent.usd).toBe(1);
    vi.setSystemTime(NOW + BUDGET_SPENT_CACHE_TTL_MS);
    const [after] = await withSpent([b]);
    expect(after.spent).toEqual(spentFor(db, b, NOW + BUDGET_SPENT_CACHE_TTL_MS));
    expect(after.spent.usd).toBe(6);
  });

  it("an edited budget or a new window misses the cache", async () => {
    settle(1);
    const b = budget();
    await withSpent([b]);
    // Edited limits: a different key, summed again.
    expect(await historySums(() => withSpent([{ ...b, limitUsd: 50 }]))).toBe(1);
    // Switched window: summed again, with the new window's figure.
    settle(7, "2026-03-10T09:00:00.000Z");
    const [day] = await withSpent([{ ...b, window: "day" }]);
    expect(day.spent.usd).toBe(7);
  });

  it("callers can't mutate the cached figure", async () => {
    settle(1);
    const b = budget();
    const [first] = await withSpent([b]);
    first.spent.usd = 999;
    expect((await withSpent([b]))[0].spent.usd).toBe(1);
  });
});
