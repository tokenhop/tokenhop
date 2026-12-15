import { describe, it, expect } from "vitest";
import { ACTIVE } from "../../src/shared/brand/index.cjs";

import {
  buildStrategyPatch,
  comboSnapshot,
  parseHedgeDelay,
  roleLabel,
  STRATEGY_EXPLAINERS,
  STRATEGIES,
  isFallbackOnly,
  parseWeight,
  validateComboName,
  isDirty,
  usageTodayForCombo,
  assignStepIds,
  pruneKeys,
} from "../../src/shared/components/combos/comboBuilder.js";

describe("roleLabel", () => {
  it("fallback: index 0 Primary, rest Backup", () => {
    expect(roleLabel("fallback", 0)).toBe("Primary");
    expect(roleLabel("fallback", 1)).toBe("Backup");
    expect(roleLabel("fallback", 5)).toBe("Backup");
  });

  it("round-robin → In rotation", () => {
    expect(roleLabel("round-robin", 0)).toBe("In rotation");
    expect(roleLabel("round-robin", 2)).toBe("In rotation");
  });

  it("weighted → Weighted", () => {
    expect(roleLabel("weighted", 0)).toBe("Weighted");
    expect(roleLabel("weighted", 1)).toBe("Weighted");
  });

  it("fusion → Panelist", () => {
    expect(roleLabel("fusion", 0)).toBe("Panelist");
    expect(roleLabel("fusion", 3)).toBe("Panelist");
  });

  it("unknown strategy → Primary/Backup ordering", () => {
    expect(roleLabel("bogus", 0)).toBe("Primary");
    expect(roleLabel("bogus", 1)).toBe("Backup");
    expect(roleLabel(undefined, 0)).toBe("Primary");
    expect(roleLabel(undefined, 2)).toBe("Backup");
  });
});

describe("STRATEGY_EXPLAINERS", () => {
  it("has board copy for all five strategies", () => {
    expect(STRATEGY_EXPLAINERS.fallback).toBe(
      `Every request starts at #1. On a rate limit, auth error or outage, ${ACTIVE.slug} moves down the list without your client noticing.`,
    );
    expect(STRATEGY_EXPLAINERS["round-robin"]).toBe(
      "Each request goes to the next model in the list, spreading load and quota evenly.",
    );
    expect(STRATEGY_EXPLAINERS.weighted).toBe(
      "Traffic splits by weight, then shifts away from accounts that are running low on quota.",
    );
    expect(STRATEGY_EXPLAINERS.fusion).toBe(
      "Every model in the panel answers in parallel. The judge reads them all and returns the best reply.",
    );
    expect(STRATEGY_EXPLAINERS.fastest).toBe(
      "The router tracks each model's recent response time and sends new requests to the quickest. Untried models go first until they have numbers. Failed attempts count as slow, so flaky models sink.",
    );
  });
});

describe("STRATEGIES", () => {
  it("has five cards with labels, descs, Material Symbols icons", () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual([
      "fallback",
      "round-robin",
      "weighted",
      "fusion",
      "fastest",
    ]);
    expect(STRATEGIES.map((s) => s.label)).toEqual([
      "Fallback",
      "Round robin",
      "Weighted",
      "Fusion",
      "Fastest",
    ]);
    expect(STRATEGIES.map((s) => s.desc)).toEqual([
      "Try in order until one answers",
      "Rotate on every request",
      "Split by weight and remaining quota",
      "Ask a panel, let a judge pick",
      "Prefer the model with the lowest recent latency",
    ]);
    expect(STRATEGIES.map((s) => s.icon)).toEqual([
      "low_priority",
      "autorenew",
      "bar_chart",
      "gavel",
      "speed",
    ]);
  });
});

describe("isFallbackOnly", () => {
  it("only weight === 0", () => {
    expect(isFallbackOnly(0)).toBe(true);
    expect(isFallbackOnly(1)).toBe(false);
    expect(isFallbackOnly("0")).toBe(false);
    expect(isFallbackOnly(undefined)).toBe(false);
  });
});

describe("parseWeight", () => {
  it("undefined → {ok:false}", () => {
    expect(parseWeight(undefined)).toEqual({ ok: false, error: "Enter a number" });
  });

  it("empty/non-finite → {ok:false,error}", () => {
    expect(parseWeight("").ok).toBe(false);
    expect(parseWeight("   ").ok).toBe(false);
    expect(parseWeight("abc").ok).toBe(false);
    expect(parseWeight(NaN).ok).toBe(false);
    expect(parseWeight(Infinity).ok).toBe(false);
  });

  it("out of range → {ok:false,error}", () => {
    expect(parseWeight(-1)).toEqual({ ok: false, error: "Weight must be between 0 and 1000" });
    expect(parseWeight(1001)).toEqual({ ok: false, error: "Weight must be between 0 and 1000" });
    expect(parseWeight("-5").ok).toBe(false);
  });

  it("accepts strings and boundary values", () => {
    expect(parseWeight("50")).toEqual({ ok: true, value: 50 });
    expect(parseWeight("0")).toEqual({ ok: true, value: 0 });
    expect(parseWeight(0)).toEqual({ ok: true, value: 0 });
    expect(parseWeight(1000)).toEqual({ ok: true, value: 1000 });
    expect(parseWeight("2.5")).toEqual({ ok: true, value: 2.5 });
  });
});

describe("validateComboName", () => {
  it("trimmed empty → Name is required", () => {
    expect(validateComboName("")).toEqual({ ok: false, error: "Name is required" });
    expect(validateComboName("   ")).toEqual({ ok: false, error: "Name is required" });
    expect(validateComboName(undefined)).toEqual({ ok: false, error: "Name is required" });
  });

  it("bad chars → allowed-set error", () => {
    expect(validateComboName("my combo!")).toEqual({
      ok: false,
      error: "Only letters, numbers, -, _ and . allowed",
    });
    expect(validateComboName("a/b")).toEqual({
      ok: false,
      error: "Only letters, numbers, -, _ and . allowed",
    });
  });

  it("accepts and trims valid names", () => {
    expect(validateComboName("coder")).toEqual({ ok: true, value: "coder" });
    expect(validateComboName("  fast-chat_2.0 ")).toEqual({ ok: true, value: "fast-chat_2.0" });
  });
});

describe("isDirty", () => {
  const saved = { name: "coder", models: ["a"], strategy: "fallback", weights: {}, judgeModel: "" };

  it("is false when draft JSON matches saved", () => {
    expect(isDirty({ saved: { ...saved }, draft: { ...saved } })).toBe(false);
  });

  it("is true when draft differs from saved", () => {
    expect(isDirty({ saved, draft: { ...saved, strategy: "weighted" } })).toBe(true);
  });

  it("is false for a missing state", () => {
    expect(isDirty(null)).toBe(false);
  });
});

describe("usageTodayForCombo", () => {
  const byModel = {
    "coder (opencode)": { requests: 3, rawModel: "coder" },
    "mimo-v2.5-free (opencode)": { requests: 2, rawModel: "mimo-v2.5-free" },
    "qwen3-coder (openrouter)": { requests: 5, rawModel: "qwen3-coder" },
    "other (x)": { requests: 100, rawModel: "other" },
  };
  const combo = { name: "coder", models: ["oc/mimo-v2.5-free", "or/qwen3-coder"] };

  it("counts direct combo hits plus member-model traffic", () => {
    expect(usageTodayForCombo(combo, byModel)).toBe(10);
  });

  it("matches bare model ids against provider/model entries", () => {
    expect(usageTodayForCombo({ name: "x", models: ["mimo-v2.5-free"] }, byModel)).toBe(2);
  });

  it("string form counts combo-name hits only", () => {
    expect(usageTodayForCombo("coder", byModel)).toBe(3);
  });

  it("returns 0 for missing data", () => {
    expect(usageTodayForCombo(combo, null)).toBe(0);
    expect(usageTodayForCombo(combo, {})).toBe(0);
    expect(usageTodayForCombo({ name: "nope", models: [] }, byModel)).toBe(0);
  });
});

describe("assignStepIds", () => {
  it("assigns fresh ids on first load", () => {
    const steps = assignStepIds(["a", "b"]);
    expect(steps).toEqual([
      { id: "step-1", model: "a" },
      { id: "step-2", model: "b" },
    ]);
  });

  it("gives duplicate models distinct ids", () => {
    const steps = assignStepIds(["m", "m", "m"]);
    expect(new Set(steps.map((s) => s.id)).size).toBe(3);
    expect(steps.map((s) => s.model)).toEqual(["m", "m", "m"]);
  });

  it("preserves per-instance identity across reorder", () => {
    const first = assignStepIds(["a", "b", "b"]);
    const [idA, idB1, idB2] = first.map((s) => s.id);
    const reordered = assignStepIds(["b", "a", "b"], first);
    expect(reordered.map((s) => s.id)).toEqual([idB1, idA, idB2]);
  });

  it("drops removed ids and mints fresh ones for added models", () => {
    const first = assignStepIds(["a", "b"]);
    const next = assignStepIds(["a", "c"], first);
    expect(next.map((s) => s.id)).toEqual(["step-1", "step-3"]);
  });

  it("is fixpoint-stable (StrictMode double render keeps ids)", () => {
    const once = assignStepIds(["x", "x"], []);
    const twice = assignStepIds(["x", "x"], once);
    expect(twice).toEqual(once);
  });
});

describe("pruneKeys", () => {
  it("keeps only valid ids", () => {
    expect(pruneKeys({ a: "1", b: "2", c: "3" }, ["a", "c"])).toEqual({ a: "1", c: "3" });
  });

  it("accepts a Set and tolerates missing input", () => {
    expect(pruneKeys({ a: "1" }, new Set(["a"]))).toEqual({ a: "1" });
    expect(pruneKeys(null, [])).toEqual({});
  });
});

describe("hedgeDelay helpers", () => {
  it.each([
    [undefined, 0, true],
    [null, 0, true],
    ["", 0, true],
    ["   ", 0, true],
    [0, 0, true],
    ["0", 0, true],
    [250, 250, true],
    ["250", 250, true],
    [10000, 10000, true],
    ["10000", 10000, true],
    [-1, 0, false],
    ["-1", 0, false],
    [10001, 0, false],
    ["10001", 0, false],
    [1.5, 0, false],
    ["1.5", 0, false],
    ["10ms", 0, false],
    ["abc", 0, false],
    ["0x10", 0, false],
    [true, 0, false],
    [{}, 0, false],
  ])("parseHedgeDelay(%j) ok=%s", (raw, value, ok) => {
    const parsed = parseHedgeDelay(raw);
    expect(parsed.ok).toBe(ok);
    if (ok) expect(parsed.value).toBe(value);
  });

  it("snapshot treats absent/blank/0 as one off state; invalid stays dirty", () => {
    const snap = (hedgeDelayMs) =>
      comboSnapshot({ models: ["a"], strategy: "fastest", hedgeDelayMs });
    expect(snap(undefined).hedgeDelayMs).toBe(0);
    expect(snap("").hedgeDelayMs).toBe(0);
    expect(snap(0).hedgeDelayMs).toBe(0);
    expect(snap(250).hedgeDelayMs).toBe(250);
    expect(isDirty({ saved: snap(250), draft: snap("250") })).toBe(false);
    expect(isDirty({ saved: snap(0), draft: snap(250) })).toBe(true);
    expect(snap("abc").hedgeDelayMs).toBe("abc");
    expect(isDirty({ saved: snap(0), draft: snap("abc") })).toBe(true);
  });

  it("save gating: blank clears saved delay with 0, invalid blocks, leaving fastest clears", () => {
    expect(
      buildStrategyPatch({ strategy: "fastest", hedgeText: "", savedEntry: { hedgeDelayMs: 250 } }),
    ).toEqual({ ok: true, patch: { fallbackStrategy: "fastest", hedgeDelayMs: 0 } });
    expect(buildStrategyPatch({ strategy: "fastest", hedgeText: "", savedEntry: {} })).toEqual({
      ok: true,
      patch: { fallbackStrategy: "fastest" },
    });
    expect(buildStrategyPatch({ strategy: "fastest", hedgeText: "abc", savedEntry: {} }).ok).toBe(
      false,
    );
    expect(buildStrategyPatch({ strategy: "fastest", hedgeText: "250", savedEntry: {} })).toEqual({
      ok: true,
      patch: { fallbackStrategy: "fastest", hedgeDelayMs: 250 },
    });
    expect(buildStrategyPatch({ strategy: "fallback", savedEntry: { hedgeDelayMs: 250 } })).toEqual(
      { ok: true, patch: { fallbackStrategy: "fallback", hedgeDelayMs: 0 } },
    );
    expect(buildStrategyPatch({ strategy: "fallback", savedEntry: {} })).toEqual({
      ok: true,
      patch: { fallbackStrategy: "fallback" },
    });
  });
});

describe("cache affinity (YAN-1211)", () => {
  it("buildStrategyPatch sends cacheAffinity only when off or turned back on", () => {
    expect(buildStrategyPatch({ strategy: "round-robin", cacheAffinity: false }).patch).toEqual({
      fallbackStrategy: "round-robin",
      cacheAffinity: false,
    });
    expect(
      buildStrategyPatch({
        strategy: "round-robin",
        cacheAffinity: true,
        savedEntry: { cacheAffinity: false },
      }).patch,
    ).toEqual({ fallbackStrategy: "round-robin", cacheAffinity: true });
    const untouched = buildStrategyPatch({ strategy: "round-robin", cacheAffinity: true });
    expect(untouched.patch).not.toHaveProperty("cacheAffinity");
    expect(buildStrategyPatch({ strategy: "round-robin" }).patch).not.toHaveProperty(
      "cacheAffinity",
    );
  });

  it("buildStrategyPatch applies to weighted and fastest but not fusion", () => {
    expect(
      buildStrategyPatch({ strategy: "weighted", cacheAffinity: false }).patch.cacheAffinity,
    ).toBe(false);
    expect(
      buildStrategyPatch({ strategy: "fastest", cacheAffinity: false }).patch.cacheAffinity,
    ).toBe(false);
    expect(
      buildStrategyPatch({ strategy: "fusion", cacheAffinity: false, savedEntry: {} }).patch,
    ).not.toHaveProperty("cacheAffinity");
  });

  it("buildStrategyPatch treats Fallback as opt-in (YAN-2469)", () => {
    // Off is the default: an untouched Fallback save writes nothing.
    expect(buildStrategyPatch({ strategy: "fallback", cacheAffinity: false }).patch).toEqual({
      fallbackStrategy: "fallback",
    });
    expect(buildStrategyPatch({ strategy: "fallback", cacheAffinity: true }).patch).toEqual({
      fallbackStrategy: "fallback",
      cacheAffinity: true,
    });
    expect(
      buildStrategyPatch({
        strategy: "fallback",
        cacheAffinity: false,
        savedEntry: { cacheAffinity: true },
      }).patch.cacheAffinity,
    ).toBe(false);
    // A stored false from a rotating strategy is already off for Fallback.
    expect(
      buildStrategyPatch({
        strategy: "fallback",
        cacheAffinity: false,
        savedEntry: { cacheAffinity: false },
      }).patch,
    ).not.toHaveProperty("cacheAffinity");
  });

  it("comboSnapshot defaults cacheAffinity to true and isDirty sees a toggle", () => {
    const snap = (cacheAffinity) =>
      comboSnapshot({ models: ["a"], strategy: "round-robin", cacheAffinity });
    expect(comboSnapshot({ models: ["a"] }).cacheAffinity).toBe(true);
    expect(snap(undefined).cacheAffinity).toBe(true);
    expect(snap(false).cacheAffinity).toBe(false);
    expect(isDirty({ saved: snap(undefined), draft: snap(true) })).toBe(false);
    expect(isDirty({ saved: snap(true), draft: snap(false) })).toBe(true);
    expect(isDirty({ saved: snap(false), draft: snap(true) })).toBe(true);
  });

  it("comboSnapshot normalizes cacheAffinity to true for non-affinity strategies", () => {
    const snap = (cacheAffinity) =>
      comboSnapshot({ models: ["a"], strategy: "fusion", cacheAffinity });
    expect(snap(false).cacheAffinity).toBe(true);
    expect(isDirty({ saved: snap(true), draft: snap(false) })).toBe(false);
  });

  it("comboSnapshot sees a Fallback toggle as an edit (YAN-2469)", () => {
    const snap = (cacheAffinity) =>
      comboSnapshot({ models: ["a"], strategy: "fallback", cacheAffinity });
    expect(isDirty({ saved: snap(false), draft: snap(true) })).toBe(true);
  });
});
