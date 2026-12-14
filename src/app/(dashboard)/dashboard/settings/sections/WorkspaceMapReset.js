"use client";
import { useCallback, useEffect, useState } from "react";
import SettingRow from "@/shared/components/SettingRow";
import Button from "@/shared/components/Button";
import { ConfirmDialog } from "@/shared/components/Modal";
import { MAP_KEYS } from "@/lib/settings/settingsScope";
import { resetWorkspaceMapKey } from "@/shared/utils/settingsApi";

const LABELS = {
  providerStrategies: "Provider routing strategies",
  providerThinking: "Default thinking levels",
  quotaVisibility: "Quota visibility",
  claudeAutoPing: "Claude Code auto-ping",
  codexAutoPing: "OpenAI Codex auto-ping",
};

/**
 * Per-key "reset to instance defaults" for the workspace's per-entry map
 * settings (YAN-910). Rows saved before per-entry inheritance (YAN-770) can
 * hold a pinned copy of the whole instance map, so later instance changes
 * never reach the workspace. Nothing is cleaned automatically: a manager
 * picks the key, confirms, and only that key's workspace entries are dropped.
 * `settings` is the page's settings object: every save replaces it, so the
 * card re-reads which keys the workspace owns after edits made elsewhere.
 * @param {{ workspaceId: string, settings?: object, onReset?: () => void }} props
 */
export default function WorkspaceMapReset({ workspaceId, settings, onReset }) {
  const [owned, setOwned] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [pending, setPending] = useState(null);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/settings`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not load workspace settings.");
      setOwned(body.data ?? {});
    } catch (error) {
      setLoadError(error.message);
    }
  }, [workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `settings` only signals a save happened.
  useEffect(() => {
    load();
  }, [load, settings]);

  const confirmReset = useCallback(async () => {
    const data = await resetWorkspaceMapKey(workspaceId, pending);
    setOwned(data);
    setPending(null);
    onReset?.();
  }, [workspaceId, pending, onReset]);

  return (
    <div className="rounded-2xl border border-line bg-panel p-5 shadow-card">
      <p className="text-[15px] font-semibold text-text">Workspace overrides</p>
      <p className="mt-0.5 text-[13px] text-muted">
        Reset a setting to use the instance defaults for every entry. Only this workspace's own
        entries for that setting are removed.
      </p>
      {loadError && (
        <p className="py-2 text-xs text-err" role="alert">
          {loadError}
        </p>
      )}
      <div className="divide-y divide-line">
        {[...MAP_KEYS].map((key) => {
          const overridden = Boolean(owned && Object.hasOwn(owned, key));
          return (
            <SettingRow
              key={key}
              label={LABELS[key] ?? key}
              description={overridden ? "Has workspace overrides" : "Uses instance defaults"}
              settingKey={key}
              control={
                <Button
                  variant="secondary"
                  size="sm"
                  icon="restart_alt"
                  disabled={!overridden}
                  onClick={() => setPending(key)}
                >
                  Reset to instance defaults
                </Button>
              }
            />
          );
        })}
      </div>
      <ConfirmDialog
        isOpen={Boolean(pending)}
        onClose={() => setPending(null)}
        onConfirm={confirmReset}
        title={`Reset ${LABELS[pending] ?? pending ?? ""}?`}
        message="This workspace's own entries for this setting are removed, and every entry follows the instance defaults again. Other settings are not changed."
        confirmText="Reset to instance defaults"
        variant="primary"
      />
    </div>
  );
}
