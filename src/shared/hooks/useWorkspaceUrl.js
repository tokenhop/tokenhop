"use client";

import { useMemo } from "react";
import { useSettingsScope } from "@/shared/hooks/useSettingsScope";
import { withWorkspace } from "@/shared/utils/workspaceUrl";

/**
 * Active-workspace URL builder for collection fetches (YAN-2592). Without
 * `?workspaceId=` the server picks the Default workspace whenever the caller
 * is a member of it, so a page in another workspace would show Default's
 * aliases, keys and providers. Wait for `ready` before fetching; inactive
 * (switch off, one user) keeps every URL unchanged.
 * @returns {{ ready: boolean, workspaceId: string|null, scoped: (url: string) => string }}
 */
export function useWorkspaceUrl() {
  const { ready, scope } = useSettingsScope();
  const workspaceId = scope?.workspaceId ?? null;
  return useMemo(
    () => ({ ready, workspaceId, scoped: (url) => withWorkspace(url, workspaceId) }),
    [ready, workspaceId],
  );
}
