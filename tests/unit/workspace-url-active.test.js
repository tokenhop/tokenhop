// YAN-2592: dashboard collection fetches name the active workspace. Without
// `?workspaceId=` the server falls back to Default for any Default member, so
// a page in another workspace showed Default's aliases, keys and providers.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// No DOM renderer installed: run the real derivation with useMemo inline.
vi.mock("react", () => ({ useMemo: (fn) => fn() }));
const authMock = vi.hoisted(() => ({ value: { status: {}, loaded: true } }));
vi.mock("@/shared/hooks/useAuthStatus", () => ({
  useAuthStatusState: () => authMock.value,
}));

import { useWorkspaceUrl } from "@/shared/hooks/useWorkspaceUrl";

// biome-ignore lint/correctness/useHookAtTopLevel: derivations compared across seeded states.
const workspaceUrl = () => useWorkspaceUrl();
const source = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const member = (activeWorkspaceId) => ({
  multiUserActive: true,
  principal: {
    role: "user",
    user: { id: "u1" },
    workspaces: [
      { id: "ws-default", name: "Default", kind: "shared", role: "member" },
      { id: "ws-team", name: "Team", kind: "shared", role: "member" },
    ],
    activeWorkspaceId,
  },
});

describe("useWorkspaceUrl", () => {
  it("scopes to a non-Default active workspace even for a Default member", () => {
    authMock.value = { status: member("ws-team"), loaded: true };
    const { ready, workspaceId, scoped } = workspaceUrl();
    expect(ready).toBe(true);
    expect(workspaceId).toBe("ws-team");
    expect(scoped("/api/keys")).toBe("/api/keys?workspaceId=ws-team");
    expect(scoped("/api/providers")).toBe("/api/providers?workspaceId=ws-team");
    expect(scoped("/api/usage/stats?period=today")).toBe(
      "/api/usage/stats?period=today&workspaceId=ws-team",
    );
  });

  it("follows a workspace switch", () => {
    authMock.value = { status: member("ws-default"), loaded: true };
    expect(workspaceUrl().scoped("/api/models/alias")).toBe(
      "/api/models/alias?workspaceId=ws-default",
    );
  });

  it("keeps legacy URLs while inactive and waits for auth", () => {
    authMock.value = { status: {}, loaded: true };
    const inactive = workspaceUrl();
    expect(inactive.workspaceId).toBeNull();
    expect(inactive.scoped("/api/keys")).toBe("/api/keys");
    authMock.value = { status: {}, loaded: false };
    expect(workspaceUrl().ready).toBe(false);
  });
});

it("scopes every collection fetch named in YAN-2592", () => {
  const dash = "src/app/(dashboard)/dashboard";
  const callers = {
    [`${dash}/basic-chat/useChatProviders.js`]: ['scoped("/api/providers")'],
    [`${dash}/usage/lib/useProviders.js`]: [
      'scoped("/api/providers")',
      'scoped("/api/provider-nodes")',
    ],
    [`${dash}/media-providers/[kind]/page.js`]: ['scoped("/api/providers")'],
    [`${dash}/media-providers/web/page.js`]: ['scoped("/api/providers")'],
    [`${dash}/media-providers/components/MediaPlayground.js`]: ['scoped("/api/keys")'],
    [`${dash}/media-providers/[kind]/[id]/components/exampleShared.js`]: ['scoped("/api/keys")'],
    [`${dash}/media-providers/[kind]/[id]/components/useTtsExample.js`]: [
      'scoped("/api/providers")',
    ],
    [`${dash}/media-providers/[kind]/[id]/components/useGenericExample.js`]: [
      'scoped("/api/providers")',
    ],
    [`${dash}/media-providers/combo/[id]/useMediaCombo.js`]: [
      'withWorkspace("/api/keys", scope?.workspaceId)',
      'withWorkspace("/api/providers", scope?.workspaceId)',
    ],
    [`${dash}/cli-tools/hooks/useToolSetupData.js`]: [
      'withWorkspace("/api/providers", scope?.workspaceId)',
    ],
    [`${dash}/cli-tools/components/setupCard.js`]: ["withWorkspace(aliasesUrl, workspaceId)"],
  };
  for (const [file, calls] of Object.entries(callers)) {
    const text = source(file);
    for (const call of calls) expect(text, file).toContain(call);
    for (const url of ["/api/keys", "/api/providers", "/api/provider-nodes"]) {
      expect(text, file).not.toMatch(new RegExp(`fetch\\(\\s*"${url}"`));
    }
  }
});

it("scopes the remaining collection fetches named in YAN-3052", () => {
  const dash = "src/app/(dashboard)/dashboard";
  const callers = {
    [`${dash}/settings/sections/AutoPingList.js`]: ['scoped("/api/providers")'],
    [`${dash}/settings/sections/ProviderOverrideList.js`]: [
      'scoped("/api/providers")',
      'scoped("/api/provider-nodes")',
    ],
    [`${dash}/usage/components/RequestLog.js`]: ['scoped("/api/provider-nodes")'],
    [`${dash}/providers/detail/ProviderDetailPage.js`]: ['scoped("/api/provider-nodes")'],
    [`${dash}/media-providers/[kind]/[id]/useMediaProviderDetail.js`]: [
      'scoped("/api/provider-nodes")',
      'scoped("/api/providers")',
    ],
    [`${dash}/media-providers/components/MediaKindSection.js`]: [
      'withWorkspace("/api/provider-nodes", workspaceId)',
    ],
    [`${dash}/media-providers/combo/[id]/useMediaCombo.js`]: [
      'withWorkspace("/api/usage/logs", scope?.workspaceId)',
    ],
  };
  for (const [file, calls] of Object.entries(callers)) {
    const text = source(file);
    for (const call of calls) expect(text, file).toContain(call);
    for (const url of ["/api/keys", "/api/providers", "/api/provider-nodes", "/api/usage/logs"]) {
      expect(text, file).not.toMatch(new RegExp(`fetch\\(\\s*"${url}"`));
    }
  }
});
