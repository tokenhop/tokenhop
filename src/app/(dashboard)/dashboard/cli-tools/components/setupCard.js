"use client";

import { useState, useEffect, useRef } from "react";
import ModelSelectModal from "@/shared/components/ModelSelectModal";
import ManualConfigModal from "@/shared/components/ManualConfigModal";
import ApiKeySelect from "./ApiKeySelect";
import EndpointSegmentedPicker from "./EndpointSegmentedPicker";
import SetupScaffold, {
  ModelTextAdd,
  NotInstalledBlock,
  SetupRow,
  SingleModelRow,
} from "./SetupScaffold";
import { rememberEndpoint } from "./cliEndpointPresets";
import { matchKnownEndpoint } from "./cliEndpointMatch";
import { deriveToolStatus } from "../lib/toolStatus";
import {
  asList,
  asMap,
  asObjectList,
  loopbackBaseUrl,
  useSetupSettings,
} from "../hooks/useSetupSettings";
import { markLocalOnly, useCliAccessStore } from "@/store/cliAccessStore";
import { isLocalOnlyResponse } from "@/shared/utils/localOnly";
import { withWorkspace } from "@/shared/utils/workspaceUrl";

import { useCliScope } from "../hooks/useCliScope";

const LOCAL_ONLY = Symbol("localOnly");
// `text` key: scripts/i18n-literals.mjs extracts it, a returned string it does not.
const APPLIED = { text: "Settings applied successfully." };

/**
 * Shared hook for the panel-style setup cards. Owns status fetching,
 * apply/reset requests, feedback and model aliases. Per-tool cards own their
 * model state, persisted fields (`useSetupSettings`) and POST bodies. Pass
 * `aliasesUrl: null` when the card already gets its model aliases as a prop.
 */
export function useSetupCard({
  statusUrl,
  aliasesUrl = "/api/models/alias",
  onStatusUpdate,
  toolId,
  tunnelPublicUrl,
  tailscaleUrl,
  getApplySuccessMessage = () => APPLIED.text,
}) {
  const { ready, canHostOps, scope } = useCliScope();
  const workspaceId = scope?.workspaceId ?? null;
  const allowed = ready && canHostOps;
  const allowedRef = useRef(allowed);
  allowedRef.current = allowed;
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(() => !useCliAccessStore.getState().localOnly);
  const [applying, setApplying] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [message, setMessage] = useState(null);
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [showManualModal, setShowManualModal] = useState(false);
  const [modelAliases, setModelAliases] = useState({});

  // Callback-ref pattern: the page re-renders (and passes a new callback
  // identity) after every status update. Depending on that identity would
  // retrigger this effect per render — the cli-tools request loop. The latest
  // callback goes in a ref; only real inputs re-trigger the fetch.
  const onStatusUpdateRef = useRef(onStatusUpdate);
  useEffect(() => {
    onStatusUpdateRef.current = onStatusUpdate;
  }, [onStatusUpdate]);

  const fetchStatus = async () => {
    if (!allowedRef.current || useCliAccessStore.getState().localOnly) {
      setChecking(false);
      return;
    }
    const generation = useCliAccessStore.getState().generation;
    setChecking(true);
    try {
      const res = await fetch(statusUrl);
      if (await isLocalOnlyResponse(res)) return markLocalOnly();
      const data = await res.json();
      if (!allowedRef.current || generation !== useCliAccessStore.getState().generation) return;
      setStatus(data);
      onStatusUpdateRef.current?.(toolId, data);
    } catch (err) {
      if (!allowedRef.current || generation !== useCliAccessStore.getState().generation) return;
      setStatus({ installed: false, error: err.message });
    } finally {
      setChecking(false);
    }
  };

  /** `endpointUrl`: the applied base URL, for a body that has no `baseUrl` field. */
  const apply = async (body, endpointUrl = body.baseUrl) => {
    setApplying(true);
    setMessage(null);
    try {
      const res = await fetch(statusUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (res.ok) {
        rememberEndpoint(endpointUrl, { tunnelPublicUrl, tailscaleUrl });
        setMessage({ type: "success", text: getApplySuccessMessage(data) });
        fetchStatus();
      } else {
        setMessage({ type: "error", text: data.error || "Failed to apply settings." });
      }
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setApplying(false);
    }
  };

  const reset = async () => {
    setRestoring(true);
    setMessage(null);
    try {
      const res = await fetch(statusUrl, { method: "DELETE" });
      const data = await res.json();
      if (res.ok) {
        // Saved card preferences stay; "Reset to defaults" clears those.
        setMessage({ type: "success", text: "Settings reset successfully." });
        fetchStatus();
      } else {
        setMessage({ type: "error", text: data.error || "Failed to reset settings." });
      }
      return res.ok;
    } catch (err) {
      setMessage({ type: "error", text: err.message });
      return false;
    } finally {
      setRestoring(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (!ready) return;
    if (!canHostOps) {
      setStatus(null);
      setChecking(false);
      return;
    }
    if (useCliAccessStore.getState().localOnly) {
      setChecking(false);
    } else {
      fetch(statusUrl)
        .then(async (res) => ((await isLocalOnlyResponse(res)) ? LOCAL_ONLY : res.json()))
        .then((data) => {
          if (cancelled) return;
          if (data === LOCAL_ONLY) return markLocalOnly();
          setStatus(data);
          onStatusUpdateRef.current?.(toolId, data);
        })
        .catch((err) => {
          if (!cancelled) setStatus({ installed: false, error: err.message });
        })
        .finally(() => {
          if (!cancelled) setChecking(false);
        });
    }
    // Members lack the connections metadata read behind aliases (YAN-374).
    (!aliasesUrl || useCliAccessStore.getState().noHost
      ? Promise.resolve(null)
      : fetch(withWorkspace(aliasesUrl, workspaceId))
    )
      .then((r) => (r?.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setModelAliases(data.aliases || {});
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [statusUrl, aliasesUrl, workspaceId, toolId, ready, canHostOps]);

  return {
    status: allowed ? status : null,
    fetchStatus,
    apply,
    reset,
    checking: !ready || (canHostOps && checking),
    applying,
    restoring,
    message,
    setMessage,
    showInstallGuide,
    setShowInstallGuide,
    modalOpen,
    setModalOpen,
    showManualModal,
    setShowManualModal,
    modelAliases,
  };
}

export { toManualConfigs } from "@/lib/cliToolConfigs/shared";

export {
  useSetupSettings,
  asList,
  asMap,
  asObjectList,
  loopbackBaseUrl,
  ApiKeySelect,
  EndpointSegmentedPicker,
  SetupScaffold,
  NotInstalledBlock,
  SetupRow,
  ModelTextAdd,
  SingleModelRow,
  ModelSelectModal,
  ManualConfigModal,
  matchKnownEndpoint,
  deriveToolStatus,
};
