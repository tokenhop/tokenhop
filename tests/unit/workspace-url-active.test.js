// YAN-2592: dashboard collection fetches name the active workspace. Without
// `?workspaceId=` the server falls back to Default for any Default member, so
// a page in another workspace showed Default's aliases, keys and providers.
import { readdirSync, readFileSync } from "node:fs";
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

it("scopes the node create, batch test, picker and quota calls named in YAN-3178", () => {
  const dash = "src/app/(dashboard)/dashboard";
  const callers = {
    [`${dash}/providers/components/AddCompatibleModal.js`]: ['scoped("/api/provider-nodes")'],
    "src/shared/components/AddCustomEmbeddingModal.js": ['scoped("/api/provider-nodes")'],
    [`${dash}/providers/useProviderActions.js`]: ['scoped("/api/providers/test-batch")'],
    "src/shared/utils/paletteVerbs.js": ['withWorkspace("/api/providers/test-batch", workspaceId)'],
    "src/shared/components/CommandPaletteProvider.js": [
      "testAllProviders(fetch, { workspaceId: helpers.workspaceId })",
    ],
    [`${dash}/providers/components/ProviderDetailSidePanel.js`]: [
      'withWorkspace("/api/models/availability", scope?.workspaceId)',
    ],
    "src/shared/components/modelSelect/useModelSelectData.js": [
      'at("/api/combos")',
      'at("/api/provider-nodes")',
      'at("/api/models/custom")',
      'at("/api/models/disabled")',
    ],
    [`${dash}/home/useHomeData.js`]: ['withWorkspace("/api/home/quota", scope?.workspaceId)'],
    [`${dash}/media-providers/[kind]/[id]/components/useTtsExample.js`]: ["fetch(scoped(url))"],
  };
  for (const [file, calls] of Object.entries(callers)) {
    const text = source(file);
    for (const call of calls) expect(text, file).toContain(call);
  }
  const useProviderActions = source(`${dash}/providers/useProviderActions.js`);
  expect(useProviderActions.match(/scoped\("\/api\/providers\/test-batch"\)/g)).toHaveLength(2);
});

// Guard: a client fetch of a workspace-scoped collection route must name the
// workspace. Bare calls fall back to Default for every Default member.
const SCOPED_ROUTES = [
  "keys",
  "providers",
  "providers/test-batch",
  "provider-nodes",
  "combos",
  "models/alias",
  "models/custom",
  "models/disabled",
  "models/availability",
  "home/quota",
  "usage/logs",
];
// file -> routes allowed bare, each with the reason.
const BARE_ALLOWED = {
  // MITM traffic runs as the owner in Default (gatewayAuth ownerPrincipal).
  "src/app/(dashboard)/dashboard/mitm/MitmPageClient.js": ["providers", "models/alias"],
  // Legacy (unhashed) key storage only: that mode has no workspaces.
  "src/app/(dashboard)/dashboard/endpoint/hooks/useApiKeys.js": ["keys"],
};

it("leaves no bare client call to a workspace-scoped route (YAN-3178 guard)", () => {
  const root = new URL("../../", import.meta.url);
  const files = [];
  const walk = (rel) => {
    for (const entry of readdirSync(new URL(rel, root), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (path !== "src/app/api") walk(path);
      } else if (/\.(js|jsx|mjs)$/.test(entry.name)) {
        files.push(path);
      }
    }
  };
  walk("src");
  const routes = SCOPED_ROUTES.map((r) => r.replace(/[/]/g, "\\/")).join("|");
  // Only raw request helpers count; URL builders (`scoped`, `withWorkspace`,
  // `request` in providers/detail/useModels.js, …) add the selector.
  const bare = new RegExp(`(\\w+)\\(\\s*"\\/api\\/(${routes})(?:\\?[^"]*)?"`, "g");
  const fetchers = new Set([
    "fetch",
    "fetchImpl",
    "fetchJson",
    "readJson",
    "load",
    "useHomeResource",
    "usePickerJson",
  ]);
  const offenders = [];
  for (const file of files) {
    const allowed = BARE_ALLOWED[file] || [];
    for (const [, callee, route] of source(file).matchAll(bare)) {
      if (!fetchers.has(callee) || allowed.includes(route)) continue;
      offenders.push(`${file}: ${callee}("/api/${route}")`);
    }
  }
  expect(offenders).toEqual([]);
});
