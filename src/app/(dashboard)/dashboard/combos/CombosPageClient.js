"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { refreshShellStatus } from "@/shared/hooks/useShellStatus";
import { useRouter, useSearchParams } from "next/navigation";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  Button,
  CardSkeleton,
  ComboFormModal,
  ConfirmModal,
  EmptyState,
} from "@/shared/components";
import { ConfirmDialog } from "@/shared/components/Modal";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import SortableComboCard from "@/shared/components/combos/SortableComboCard";
import ComboEditor from "@/shared/components/combos/ComboEditor";
import CapabilityAdapterCard from "@/shared/components/combos/CapabilityAdapterCard";
import useUnsavedComboGuard from "@/shared/components/combos/useUnsavedComboGuard";
import { useCommandPalette } from "@/shared/components/CommandPaletteProvider";
import { useSettingsScope } from "@/shared/hooks/useSettingsScope";
import { withWorkspace } from "../providers/connectTarget";
import {
  comboStrategyKeyFor,
  loadSettings,
  onHttpError,
  patchSettings,
  settingsEndpoint,
} from "@/shared/utils/settingsApi";
import {
  commitModelsIntoList,
  saveComboRoute,
  shouldReseedDraft,
} from "@/shared/components/combos/comboSave";
import {
  adapterWarnings,
  CAPABILITY_ADAPTER_CAPS,
  comboSnapshot,
  isDirty,
  buildStrategyPatch,
  STRATEGIES,
  STRATEGY_PILL,
  usageTodayForCombo,
  resolveCacheAffinity,
} from "@/shared/components/combos/comboBuilder";

const EMPTY_CAP_ENTRY = { enabled: true, roundRobin: false, models: [] };

/**
 * Combos URL with `combo` and/or `create` changed. Other params and the hash
 * are preserved; `undefined` leaves a key untouched, `null`/`false` removes it.
 * @param {string} search `location.search` plus optional `location.hash`
 * @param {{combo?: string|null, create?: boolean}} changes
 */
export function comboHref(search, changes) {
  const raw = search || "";
  const hashIndex = raw.indexOf("#");
  const params = new URLSearchParams(hashIndex === -1 ? raw : raw.slice(0, hashIndex));
  const hash = hashIndex === -1 ? "" : raw.slice(hashIndex);
  if (changes.combo !== undefined) {
    if (changes.combo) params.set("combo", changes.combo);
    else params.delete("combo");
  }
  if (changes.create !== undefined) {
    if (changes.create) params.set("create", "1");
    else params.delete("create");
  }
  const query = params.toString();
  return `${query ? `/dashboard/combos?${query}` : "/dashboard/combos"}${hash}`;
}

/**
 * Every combos URL change goes through the App Router — never raw history —
 * so useSearchParams, Back/Forward and in-flight navigations stay in one
 * consistent history. Skips no-op navigations.
 */
function navigateCombos(router, changes, method = "replace") {
  const current = `${window.location.search}${window.location.hash}`;
  const href = comboHref(current, changes);
  if (href === `${window.location.pathname}${current}`) return;
  if (method === "push") router.push(href, { scroll: false });
  else router.replace(href, { scroll: false });
}

/**
 * Pure URL-state helpers for the linkable ?combo=<id> / ?create=1 params.
 * Kept pure (no window) so they are unit-testable. Other params preserved
 * because callers only set/delete the one key they own.
 */
export function readComboSelection(search) {
  return new URLSearchParams(search || "").get("combo") || null;
}

export function readCreateRequested(search) {
  return new URLSearchParams(search || "").get("create") === "1";
}

/**
 * Pick the combo to select for a `?combo=` value: the requested id when it
 * exists, else the current selection when it still exists, else the first
 * combo, else null.
 * @param {string|null} requested
 * @param {Array<{id: string}>} combos
 * @param {string|null} current
 * @returns {string|null}
 */
export function resolveComboSelection(requested, combos, current) {
  const list = Array.isArray(combos) ? combos : [];
  if (requested && list.some((c) => c.id === requested)) return requested;
  if (current && list.some((c) => c.id === current)) return current;
  return list[0]?.id || null;
}

/** Legacy stored form was an array of {model, enabled}. */
export function normalizeCapEntry(entry) {
  if (Array.isArray(entry)) {
    return {
      enabled: true,
      roundRobin: false,
      models: entry.map((e) => e?.model || e).filter(Boolean),
    };
  }
  if (entry && typeof entry === "object") {
    return {
      enabled: entry.enabled !== false,
      roundRobin: !!entry.roundRobin,
      models: Array.isArray(entry.models) ? entry.models.filter(Boolean) : [],
    };
  }
  return { ...EMPTY_CAP_ENTRY };
}

function strategyOf(comboStrategies, key) {
  return comboStrategies?.[key]?.fallbackStrategy || "fallback";
}

/** Saved hedge delay as editor text: absent/0 is blank (off). */
function hedgeTextOf(entry) {
  const ms = entry?.hedgeDelayMs;
  return Number.isInteger(ms) && ms > 0 ? String(ms) : "";
}

function strategyLabelOf(id) {
  return STRATEGIES.find((s) => s.id === id)?.label || "Fallback";
}

/**
 * Combos route builder: list column (combo cards + capability adapter card)
 * and an editor card for the selected combo.
 */
export default function CombosPageClient() {
  const [combos, setCombos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [activeProviders, setActiveProviders] = useState([]);
  const [comboStrategies, setComboStrategies] = useState({});
  const [capacityAdapter, setCapacityAdapter] = useState({
    vision: { ...EMPTY_CAP_ENTRY },
    audioInput: { ...EMPTY_CAP_ENTRY },
  });
  const [usageToday, setUsageToday] = useState({});
  const [modelAliases, setModelAliases] = useState({});
  // Editor draft state lives here so Save/Delete/rename hit the real APIs.
  // draftModels/draftStrategy/draftWeights/draftJudge start from the selected
  // combo on selection and reset after every successful server round-trip.
  const [draftModels, setDraftModels] = useState(null);
  const [draftStrategy, setDraftStrategy] = useState("fallback");
  const [draftWeights, setDraftWeights] = useState({});
  const [draftJudge, setDraftJudge] = useState("");
  // Raw text so an invalid value stays visible (and blocks Save) while typing.
  const [draftHedge, setDraftHedge] = useState("");
  const [draftAffinity, setDraftAffinity] = useState(true);
  const [headroom, setHeadroom] = useState({});
  const [headroomQuotaSource, setHeadroomQuotaSource] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [adapterError, setAdapterError] = useState("");
  const [adapterToOpen, setAdapterToOpen] = useState(null);
  const [saveAnnouncement, setSaveAnnouncement] = useState("");
  const [confirmState, setConfirmState] = useState(null);
  const { getCaps } = useModelCaps();
  const strategiesRef = useRef(comboStrategies);
  const saveQueueRef = useRef(Promise.resolve());
  const editGenerationRef = useRef(0);
  const selectedIdRef = useRef(null);
  // Stable, always-mounted focus target for a successful combo move: the moved
  // card (and, for the last combo, the whole list) is removed by the refresh.
  const combosHeadingRef = useRef(null);

  useEffect(() => {
    strategiesRef.current = comboStrategies;
  }, [comboStrategies]);

  // URL is the source of truth. useSearchParams changes on same-route
  // router.push (the palette) and Back/Forward; Next keeps this page mounted
  // for search-only changes. Clicks navigate with router.push, so there is no
  // pushState/setState race for Next to reconcile behind the scenes.
  const searchParams = useSearchParams();
  const router = useRouter();
  const searchString = searchParams?.toString() ?? "";
  const navigate = (id, method) => navigateCombos(router, { combo: id }, method);
  const requestedComboId = readComboSelection(searchString);
  const createRequested = readCreateRequested(searchString);
  const requestedCombo = combos.some((c) => c.id === requestedComboId) ? requestedComboId : null;

  // Missing/invalid ?combo= falls back via navigation once the list is known.
  // navigate derives from router + location at call time so the effect does
  // not hold a stale closure over it. The last valid URL selection becomes the
  // fallback source, so a palette jump is never lost to a stale selectedId.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const lastValidSelectionRef = useRef(requestedCombo || selectedId);
  if (requestedCombo) lastValidSelectionRef.current = requestedCombo;
  const fallbackId = resolveComboSelection(
    null,
    combos,
    lastValidSelectionRef.current ?? selectedId,
  );
  const [committedComboId, setCommittedComboId] = useState(null);
  const selectedComboId =
    committedComboId && combos.some((c) => c.id === committedComboId)
      ? committedComboId
      : requestedCombo || fallbackId;
  const guardRef = useRef(null);
  const routeDirtyRef = useRef(false);
  const internalSelectionRef = useRef(null);
  useEffect(() => {
    if (loading || loadError || !combos.length || committedComboId) return;
    setCommittedComboId(requestedCombo || fallbackId);
  }, [loading, loadError, combos.length, committedComboId, requestedCombo, fallbackId]);
  useEffect(() => {
    if (loading || loadError || createRequested) return;
    if (requestedComboId === selectedComboId) {
      internalSelectionRef.current = null;
      return;
    }
    if (internalSelectionRef.current === selectedComboId) return;
    if (!requestedCombo) {
      navigateRef.current(selectedComboId, "replace");
      return;
    }
    if (!routeDirtyRef.current) {
      setCommittedComboId(requestedCombo);
      return;
    }
    navigateRef.current(selectedComboId, "replace");
    guardRef.current?.request(() => {
      internalSelectionRef.current = requestedCombo;
      selectedIdRef.current = requestedCombo;
      editGenerationRef.current += 1;
      setCommittedComboId(requestedCombo);
      navigateRef.current(requestedCombo, "push");
    });
  }, [requestedComboId, requestedCombo, selectedComboId, createRequested, loading, loadError]);

  useEffect(() => {
    if (!createRequested) {
      setShowCreateModal(false);
      return;
    }
    if (routeDirtyRef.current && !showCreateModal) {
      navigateCombos(router, { create: false });
      guardRef.current?.request(() => {
        setShowCreateModal(true);
        navigateCombos(router, { create: true });
      });
    } else setShowCreateModal(true);
  }, [createRequested, router, showCreateModal]);

  const selectCombo = (id) => {
    if (id === selectedComboId) return;
    guard.requestNavigation(() => {
      internalSelectionRef.current = id;
      selectedIdRef.current = id;
      editGenerationRef.current += 1;
      setCommittedComboId(id);
      setSelectedId(id);
      navigate(id, "push");
    });
  };
  const openCreate = () =>
    guard.requestNavigation(() => {
      setShowCreateModal(true);
      navigateCombos(router, { create: true });
    });
  const closeCreate = () => {
    setShowCreateModal(false);
    navigateCombos(router, { create: false });
  };

  // Drag-and-drop: reorder locally, persist, roll back on failure.
  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const handleComboDragEnd = (event) => {
    const { active, over } = event;
    if (!active?.id || !over?.id || active.id === over.id) return;
    const from = combos.findIndex((c) => c.id === active.id);
    const to = combos.findIndex((c) => c.id === over.id);
    if (from === -1 || to === -1) return;
    const previous = combos;
    const reordered = arrayMove(combos, from, to);
    const moved = combos[from];
    const moveLabel = `Moved ${moved?.name || "combo"} to position ${to + 1} of ${combos.length}`;
    setCombos(reordered);
    setSaveAnnouncement(moveLabel);
    fetch(withWorkspace("/api/combos/reorder", scope?.workspaceId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: reordered.map((c) => c.id) }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
      })
      .catch(() => {
        setCombos(previous);
        setSaveAnnouncement("Couldn't save combo order");
      });
  };

  const { ready, scope, canManageInstance } = useSettingsScope();
  const loadGenerationRef = useRef(0);
  const fetchData = useCallback(async () => {
    // Latest load wins: a workspace switch must not be overwritten by an older response.
    const generation = ++loadGenerationRef.current;
    const isCurrent = () => loadGenerationRef.current === generation;
    setLoadError("");
    try {
      const [combosRes, providersRes, settingsData, usageRes, aliasRes] = await Promise.all([
        fetch(withWorkspace("/api/combos", scope?.workspaceId)),
        fetch(withWorkspace("/api/providers", scope?.workspaceId)),
        loadSettings(scope, { canManageInstance }).catch(onHttpError({})),
        fetch(withWorkspace("/api/usage/stats?period=today", scope?.workspaceId)),
        fetch(withWorkspace("/api/models/alias", scope?.workspaceId)),
      ]);
      if (!combosRes.ok) throw new Error(`combos ${combosRes.status}`);
      const combosData = await combosRes.json();
      const providersData = providersRes.ok ? await providersRes.json() : {};
      const usageData = usageRes.ok ? await usageRes.json() : {};
      const aliasData = aliasRes.ok ? await aliasRes.json() : {};

      if (!isCurrent()) return;
      // Only LLM combos here — webSearch/webFetch combos belong to media-providers/web.
      const list = (combosData.combos || []).filter((c) => !c.kind || c.kind === "llm");
      setCombos(list);
      // Selection derives from the URL on every render, so refetches only need
      // to keep a valid selectedId fallback for missing/invalid params.
      setSelectedId((prev) => resolveComboSelection(null, list, prev));
      setActiveProviders(providersData.connections || []);
      setComboStrategies(settingsData.comboStrategies || {});
      const rawAdapter = settingsData.capacityAdapter || {};
      const normalized = {};
      for (const key of CAPABILITY_ADAPTER_CAPS)
        normalized[key] = normalizeCapEntry(rawAdapter[key]);
      setCapacityAdapter(normalized);
      const byModel = usageData.byModel || {};
      const today = {};
      for (const c of list) today[c.id] = usageTodayForCombo(c, byModel);
      setUsageToday(today);
      setModelAliases(aliasData.aliases || {});
    } catch (error) {
      if (isCurrent()) setLoadError(error?.message || "Failed to load combos");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [scope, canManageInstance]);

  useEffect(() => {
    setCombos([]);
    setActiveProviders([]);
    setModelAliases({});
    setUsageToday({});
    if (ready) fetchData();
    return () => {
      loadGenerationRef.current++;
    };
  }, [ready, fetchData]);

  const selected = combos.find((c) => c.id === selectedComboId) || null;
  const strategyKey = (combo) => comboStrategyKeyFor(scope, combo);
  const selectedStrategy = selected
    ? strategyOf(comboStrategies, strategyKey(selected))
    : "fallback";
  const selectedSnapshot =
    selected != null && draftModels != null
      ? comboSnapshot({
          models: draftModels,
          strategy: draftStrategy,
          weights: draftWeights,
          judge: draftJudge,
          hedgeDelayMs: draftStrategy === "fastest" ? draftHedge : 0,
          cacheAffinity: draftAffinity,
        })
      : null;
  const savedSnapshot =
    selected != null
      ? comboSnapshot({
          models: selected.models || [],
          strategy: selectedStrategy,
          weights: comboStrategies[strategyKey(selected)]?.weights || {},
          judge: comboStrategies[strategyKey(selected)]?.judgeModel || "",
          hedgeDelayMs:
            selectedStrategy === "fastest"
              ? hedgeTextOf(comboStrategies[strategyKey(selected)])
              : 0,
          cacheAffinity: resolveCacheAffinity(
            selectedStrategy,
            comboStrategies[strategyKey(selected)]?.cacheAffinity,
          ),
        })
      : null;
  const routeDirty =
    !!selectedSnapshot && isDirty({ saved: savedSnapshot, draft: selectedSnapshot });
  const guard = useUnsavedComboGuard(routeDirty, () => {
    if (!selected) return;
    routeDirtyRef.current = false;
    seededIdRef.current = selected.id;
    applyServerState(selected, strategiesRef.current);
  });
  guardRef.current = guard;
  const { registerRouteGuard } = useCommandPalette() || {};
  useEffect(() => {
    if (!registerRouteGuard) return;
    const unregister = registerRouteGuard(guard);
    return unregister;
  }, [registerRouteGuard, guard]);
  routeDirtyRef.current = routeDirty;
  const emptyAdapters = adapterWarnings(capacityAdapter);
  // Edit generation: bumped on every draft change and on selection reseed so
  // a late save response can tell whether its snapshot is still current.

  // Seed the editor draft on selection change only. Server round-trips
  // (fetchData, weight/judge auto-saves) must never wipe unsaved edits:
  // Save flows re-seed explicitly via applyServerState below.
  const seededIdRef = useRef(null);
  const applyServerState = (combo, strategies) => {
    editGenerationRef.current += 1;
    if (!combo) {
      setDraftModels(null);
      return;
    }
    setDraftModels(combo.models || []);
    setDraftStrategy(strategyOf(strategies, strategyKey(combo)));
    setDraftWeights(strategies[strategyKey(combo)]?.weights || {});
    setDraftJudge(strategies[strategyKey(combo)]?.judgeModel || "");
    setDraftHedge(hedgeTextOf(strategies[strategyKey(combo)]));
    setDraftAffinity(
      resolveCacheAffinity(
        strategyOf(strategies, strategyKey(combo)),
        strategies[strategyKey(combo)]?.cacheAffinity,
      ),
    );
    setSaveError("");
  };
  useEffect(() => {
    if (selected?.id === seededIdRef.current) return;
    seededIdRef.current = selected?.id || null;
    applyServerState(selected, strategiesRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  selectedIdRef.current = selectedComboId;

  // Headroom re-fetches when models change; an effect-local cancelled flag
  // drops stale responses so an older request never overwrites a newer one.
  // quotaByModel (additive YAN-411 detail) carries the remaining-quota source
  // so weighted shares can explain which numbers shifted them.
  const selectedIdForHeadroom = selected?.id;
  useEffect(() => {
    if (!selectedIdForHeadroom || draftStrategy !== "weighted" || !draftModels?.length) {
      setHeadroom({});
      setHeadroomQuotaSource({});
      return;
    }
    let cancelled = false;
    fetch(`/api/combos/${selectedIdForHeadroom}/headroom`)
      .then((res) => (res.ok ? res.json() : {}))
      .then((data) => {
        if (cancelled) return;
        setHeadroom(data.headroom || {});
        const detail = data.quotaByModel || {};
        setHeadroomQuotaSource(
          Object.fromEntries(Object.entries(detail).map(([m, d]) => [m, d?.source || "static"])),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedIdForHeadroom, draftStrategy, draftModels]);

  const handleSetCapacityAdapter = async (next) => {
    const prev = capacityAdapter;
    setCapacityAdapter(next);
    setAdapterError("");
    try {
      await patchSettings({ capacityAdapter: next }, scope);
    } catch (error) {
      setCapacityAdapter(prev);
      setAdapterError(error?.message || "Failed to save adapter");
    }
  };

  const handleCreate = async (data) => {
    const res = await fetch(withWorkspace("/api/combos", scope?.workspaceId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "Failed to create combo");
    }
    const created = await res.json().catch(() => null);
    // Refetch first so the new combo is in the list, then select it and drop
    // ?create=1 in one navigation so the two URL writes can't race.
    await fetchData();
    refreshShellStatus();
    setShowCreateModal(false);
    if (created?.id) {
      setSelectedId(created.id);
      navigateCombos(router, { combo: created.id, create: false }, "push");
    } else {
      navigateCombos(router, { create: false });
    }
  };

  // Atomic per-combo strategy patch: server merges `patch` into
  // settings.comboStrategies[name] and drops the entry when the strategy
  // resolves to default "fallback". Serialized so rapid edits never race.
  // YAN-749: scoped, select by combo id (the workspace map is id-keyed; a
  // deleted id is a 409, never a same-named newer combo). Unscoped keeps the
  // legacy name selector.
  const handleSetComboStrategy = (combo, patch) => {
    const comboName = combo.name;
    const entryKey = comboStrategyKeyFor(scope, combo);
    const run = saveQueueRef.current
      .then(async () => {
        const selector = scope?.workspaceId ? { id: combo.id } : { name: comboName };
        const res = await fetch(settingsEndpoint("comboStrategies", scope), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ comboStrategyPatch: { ...selector, patch } }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || `Save failed (${res.status})`);
        }
        const base = strategiesRef.current[entryKey] || {};
        const next = { ...base, ...patch };
        if (patch.weights) next.weights = { ...base.weights, ...patch.weights };
        const updated = { ...strategiesRef.current };
        if (!next.fallbackStrategy) {
          delete updated[entryKey];
        } else {
          updated[entryKey] = next;
        }
        strategiesRef.current = updated;
        setComboStrategies(updated);
        return { ok: true };
      })
      .catch((error) => ({ ok: false, error: error?.message || "Save failed — network error" }));
    saveQueueRef.current = run;
    return run;
  };

  const selectedEntry = selected ? comboStrategies[strategyKey(selected)] || {} : {};
  const healthByProvider = healthByConnections(activeProviders);
  const providerLabelById = providerLabelsByConnections(activeProviders);

  const handleSaveRoute = async () => {
    if (!selected || saving) return;
    // Snapshot everything the save touches: the user may switch combos or
    // keep editing while the requests are in flight, so nothing below may
    // read live `selected`/draft state after an await.
    const savedId = selected.id;
    const savedName = selected.name;
    const generation = editGenerationRef.current;
    const models = [...(draftModels || [])];
    const built = buildStrategyPatch({
      strategy: draftStrategy,
      hedgeText: draftHedge,
      savedEntry: selectedEntry,
      weights: draftWeights,
      judge: draftJudge,
      cacheAffinity: draftAffinity,
    });
    if (!built.ok) {
      setSaveError(built.error);
      return;
    }
    const patch = built.patch;
    setSaving(true);
    setSaveError("");
    setSaveAnnouncement("");
    try {
      await saveComboRoute({
        putModels: async () => {
          // Persist the ordered models first (PUT validates name/models server-side).
          const res = await fetch(`/api/combos/${savedId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ models }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || "Failed to save route");
          }
          const combo = await res.json().catch(() => null);
          return { id: combo?.id || savedId, models: combo?.models || models };
        },
        patchStrategy: async () => {
          // Then the strategy (weights delta only; judge included for fusion).
          const result = await handleSetComboStrategy({ id: savedId, name: savedName }, patch);
          if (!result?.ok) throw new Error(result?.error || "Failed to save strategy");
        },
        // Models committed even when the strategy PATCH fails afterwards:
        // merge them into the list row immediately so Discard and the editor
        // never show stale models the server no longer has.
        onModelsCommitted: (commit) => commitModelsIntoList(commit, setCombos),
        onSaved: (commit) => {
          // Reseed the draft only when the saved combo is still selected and
          // no newer edits happened while the save was in flight.
          if (
            shouldReseedDraft(savedId, generation, selectedIdRef.current, editGenerationRef.current)
          ) {
            seededIdRef.current = savedId;
            applyServerState(
              { id: savedId, name: savedName, models: commit.models },
              strategiesRef.current,
            );
          }
          if (selectedIdRef.current === savedId) setSaveAnnouncement("Saved");
        },
      });
    } catch (error) {
      if (selectedIdRef.current === savedId) {
        setSaveAnnouncement("Couldn't save");
        setSaveError(error?.message || "Failed to save");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRename = async (nextName) => {
    if (!selected || nextName === selected.name) return;
    setSaving(true);
    setSaveError("");
    try {
      const res = await fetch(`/api/combos/${selected.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nextName }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to rename combo");
      }
      await fetchData();
    } catch (error) {
      setSaveError(error?.message || "Failed to rename");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!selected) return;
    // Capture id/name now: the confirm dialog stays open while the user can
    // still switch selection, so the confirm must not read live `selected`.
    const { id: deleteId, name: deleteName } = selected;
    setConfirmState({
      title: "Delete combo",
      message: `Delete combo "${deleteName}"? This cannot be undone.`,
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch(`/api/combos/${deleteId}`, { method: "DELETE" });
          if (!res.ok) throw new Error(`delete ${res.status}`);
          setComboStrategies((prev) => {
            if (!Object.hasOwn(prev, deleteName)) return prev;
            const next = { ...prev };
            delete next[deleteName];
            strategiesRef.current = next;
            return next;
          });
          const rest = combos.filter((c) => c.id !== deleteId);
          const nextId = resolveComboSelection(
            null,
            rest,
            selectedId === deleteId ? null : selectedId,
          );
          if (selectedComboId === deleteId) navigate(nextId, "replace");
          setCombos(rest);
          setSelectedId(nextId);
          refreshShellStatus();
        } catch (error) {
          setSaveError(error?.message || "Failed to delete combo");
        }
      },
    });
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-4" role="status" aria-label="Loading combos">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  if (loadError && combos.length === 0) {
    return (
      <EmptyState
        icon="error"
        title="Couldn't load combos"
        body={loadError}
        action={
          <Button
            icon="refresh"
            onClick={() => {
              setLoading(true);
              fetchData();
            }}
          >
            Retry
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <span aria-live="polite" className="sr-only">
        {saveAnnouncement}
      </span>
      <h2 ref={combosHeadingRef} tabIndex={-1} className="sr-only">
        Combos
      </h2>

      {combos.length === 0 ? (
        <EmptyState
          icon="layers"
          title="No combos yet"
          body="Create model combos with fallback support."
          action={
            <Button icon="add" onClick={openCreate}>
              New combo
            </Button>
          }
        />
      ) : (
        <div className="flex min-w-0 flex-col gap-6 lg:flex-row lg:items-start">
          {/* List column */}
          <div className="flex w-full min-w-0 shrink-0 flex-col gap-3 lg:w-80">
            <Button variant="secondary" icon="add" fullWidth onClick={openCreate}>
              New combo
            </Button>
            <DndContext
              sensors={dndSensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis, restrictToParentElement]}
              onDragEnd={handleComboDragEnd}
            >
              <SortableContext
                items={combos.map((c) => c.id)}
                strategy={verticalListSortingStrategy}
              >
                <ul aria-label="Combos" className="m-0 flex list-none flex-col gap-3 p-0">
                  {combos.map((combo, index) => {
                    const sid = strategyOf(comboStrategies, strategyKey(combo));
                    return (
                      <SortableComboCard
                        key={combo.id}
                        combo={combo}
                        index={index}
                        total={combos.length}
                        strategy={sid}
                        strategyLabel={strategyLabelOf(sid)}
                        strategyVariant={STRATEGY_PILL[sid] || "brand"}
                        usageToday={usageToday[combo.id] || 0}
                        selected={combo.id === selectedComboId}
                        onSelect={selectCombo}
                        onMoved={fetchData}
                        successFocusRef={combosHeadingRef}
                      />
                    );
                  })}
                </ul>
              </SortableContext>
            </DndContext>
            {emptyAdapters.length > 0 && (
              <p role="status" className="text-xs text-warn">
                Capability adapter on, empty pool:{" "}
                {emptyAdapters.map((key) => (key === "vision" ? "vision" : "audio")).join(", ")}.
                Pick a pool below to add a model.
              </p>
            )}
            <section aria-label="Capability adapter" className="flex flex-col gap-3">
              <h2 className="text-xs font-semibold tracking-wider text-muted uppercase">
                Capability adapter
              </h2>
              <CapabilityAdapterCard
                capacityAdapter={capacityAdapter}
                activeCapForModal={adapterToOpen}
                onActiveCapChange={setAdapterToOpen}
                onChange={handleSetCapacityAdapter}
                activeProviders={activeProviders}
                getCaps={getCaps}
              />
              {adapterError && (
                <p role="alert" className="text-xs text-err">
                  {adapterError}
                </p>
              )}
            </section>
          </div>

          {/* Editor */}
          {selected && draftModels !== null && (
            <ComboEditor
              key={selected.id}
              combo={{ ...selected, models: draftModels }}
              strategy={draftStrategy}
              weights={draftWeights}
              judgeModel={draftJudge}
              hedgeDelayMs={draftHedge}
              cacheAffinity={draftAffinity}
              headroom={headroom}
              headroomQuotaSource={headroomQuotaSource}
              savedModels={selected.models || []}
              healthByProvider={healthByProvider}
              providerLabelById={providerLabelById}
              saving={saving}
              dirty={routeDirty}
              emptyAdapters={emptyAdapters}
              onAddAdapterModel={setAdapterToOpen}
              saveError={saveError}
              onRename={handleRename}
              onDelete={handleDelete}
              onSave={handleSaveRoute}
              onDiscard={() => applyServerState(selected, strategiesRef.current)}
              onStrategyChange={(s) => {
                editGenerationRef.current += 1;
                // Fallback is opt-in (YAN-2469): switching between strategies with
                // different defaults restarts the toggle at the new strategy's
                // default, or at the stored value when going back to the saved
                // strategy, so a switch never opts a combo in silently.
                if (resolveCacheAffinity(s) !== resolveCacheAffinity(draftStrategy)) {
                  setDraftAffinity(
                    selected && s === selectedStrategy
                      ? resolveCacheAffinity(
                          s,
                          comboStrategies[strategyKey(selected)]?.cacheAffinity,
                        )
                      : resolveCacheAffinity(s),
                  );
                }
                setDraftStrategy(s);
                setSaveError("");
              }}
              onWeightSave={(model, value) => {
                editGenerationRef.current += 1;
                setDraftWeights((prev) => ({ ...prev, [model]: value }));
                setSaveError("");
              }}
              onJudgeChange={(value) => {
                editGenerationRef.current += 1;
                setDraftJudge(value);
                setSaveError("");
              }}
              onHedgeDelayChange={(value) => {
                editGenerationRef.current += 1;
                setDraftHedge(value);
                setSaveError("");
              }}
              onCacheAffinityChange={(value) => {
                editGenerationRef.current += 1;
                setDraftAffinity(value);
                setSaveError("");
              }}
              onModelsChange={(next) => {
                editGenerationRef.current += 1;
                setDraftModels(next);
                setSaveError("");
              }}
              activeProviders={activeProviders}
              modelAliases={modelAliases}
            />
          )}
        </div>
      )}

      {showCreateModal && (
        <ComboFormModal
          key="create"
          isOpen={showCreateModal}
          onClose={closeCreate}
          onSave={handleCreate}
          activeProviders={activeProviders}
        />
      )}

      <ConfirmDialog
        isOpen={guard.pending}
        onClose={guard.cancel}
        onConfirm={guard.confirm}
        title="Discard unsaved changes?"
        message="This combo has route changes that aren't saved. Leave without saving them?"
        confirmText="Discard changes"
        cancelText="Keep editing"
      />

      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={confirmState?.title || "Confirm"}
        message={confirmState?.message}
        variant="danger"
      />
    </div>
  );
}

/**
 * Real connection state per provider id: Healthy (active), Auth error /
 * Unavailable (error), Paused (all disabled), or No data. Mirrors the
 * providers page effective-status semantics.
 */
export function healthByConnections(connections) {
  const byProvider = {};
  for (const c of connections || []) {
    if (!byProvider[c.provider]) byProvider[c.provider] = [];
    byProvider[c.provider].push(c);
  }
  const out = {};
  for (const [providerId, list] of Object.entries(byProvider)) {
    const effective = (conn) => {
      const cooling = Object.entries(conn).some(
        ([k, v]) => k.startsWith("modelLock_") && v && new Date(v).getTime() > Date.now(),
      );
      return conn.testStatus === "unavailable" && !cooling ? "active" : conn.testStatus;
    };
    const statuses = list.map(effective);
    if (list.length > 0 && list.every((c) => c.isActive === false)) {
      out[providerId] = { label: "Paused", variant: "neutral" };
    } else if (statuses.some((s) => s === "active" || s === "success")) {
      out[providerId] = { label: "Healthy", variant: "ok" };
    } else if (statuses.some((s) => s === "error" || s === "expired" || s === "unavailable")) {
      const tag = errorTag(
        list.find(
          (c) =>
            effective(c) === "error" ||
            effective(c) === "expired" ||
            effective(c) === "unavailable",
        ),
      );
      out[providerId] = { label: tag || "Error", variant: "err" };
    } else {
      out[providerId] = { label: "No data", variant: "neutral" };
    }
  }
  return out;
}

function errorTag(conn) {
  if (!conn) return null;
  if (conn.lastErrorType === "upstream_rate_limited") return "429";
  if (conn.lastErrorType === "upstream_unavailable") return "5XX";
  if (
    conn.lastErrorType === "upstream_auth_error" ||
    conn.lastErrorType === "auth_missing" ||
    conn.lastErrorType === "token_refresh_failed" ||
    conn.lastErrorType === "token_expired"
  ) {
    return "Auth error";
  }
  const code = Number(conn.errorCode);
  if (Number.isFinite(code) && code >= 400) return String(code);
  return "Error";
}

function providerLabelsByConnections(connections) {
  const map = {};
  for (const c of connections || []) {
    if (c.provider && !map[c.provider]) map[c.provider] = c.name || c.provider;
  }
  return map;
}
