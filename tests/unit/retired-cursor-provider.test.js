// YAN-3215: the Cursor IDE provider is removed. Saved cursor connections stay
// in storage (never auto-deleted) but are never routed; cursor/... and cu/...
// model requests get a clear 400 that names Grok CLI.
import { describe, expect, it } from "vitest";
import {
  groupRetiredConnections,
  isRetiredProvider,
  retiredProviderId,
  retiredProviderMessage,
} from "../../open-sse/config/retiredProviders.js";
import REGISTRY from "../../open-sse/providers/registry/index.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import {
  createProviderConnectionUnscoped,
  getProviderConnectionsUnscoped,
  updateSettings,
} from "../../src/lib/db/index.js";
import { handleChat } from "../../src/sse/handlers/chat.js";
import { handleComboChat, isModelScopedError } from "../../open-sse/services/combo.js";
import { getProviderCredentials } from "../../src/sse/services/auth.js";

const chat = (model) =>
  handleChat(
    new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
    }),
  );

describe("retired provider table", () => {
  it("resolves cursor and its cu alias, nothing else", () => {
    expect(retiredProviderId("cursor")).toBe("cursor");
    expect(retiredProviderId("cu")).toBe("cursor");
    expect(isRetiredProvider("grok-cli")).toBe(false);
    expect(isRetiredProvider(undefined)).toBe(false);
    expect(retiredProviderMessage("cu")).toMatch(/Cursor IDE is no longer supported/);
    expect(retiredProviderMessage("cu")).toContain("Grok CLI (Grok Build)");
    expect(retiredProviderMessage("openai")).toBeNull();
  });

  it("is gone from the registry and executors; grok-cli stays", () => {
    expect(REGISTRY.some((e) => e.id === "cursor" || e.alias === "cu")).toBe(false);
    expect(REGISTRY.some((e) => e.id === "grok-cli")).toBe(true);
    expect(getExecutor("grok-cli")).toBeTruthy();
    expect(getExecutor("cursor").constructor.name).toBe(getExecutor("unknown-x").constructor.name);
  });

  it("groups saved cursor connections for the notice", () => {
    const groups = groupRetiredConnections([
      { id: "a", provider: "cursor" },
      { id: "b", provider: "openai" },
      { id: "c", provider: "cursor" },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: "cursor", name: "Cursor IDE", replacement: "grok-cli" });
    expect(groups[0].connections.map((c) => c.id)).toEqual(["a", "c"]);
    expect(groupRetiredConnections([{ id: "b", provider: "openai" }])).toEqual([]);
    expect(groupRetiredConnections(null)).toEqual([]);
  });
});

describe("saved cursor connections and requests", () => {
  it("answers cursor/... and cu/... with a 410 that names Grok CLI", async () => {
    await updateSettings({ requireApiKey: false });
    for (const model of ["cursor/default", "cu/claude-4-sonnet"]) {
      const res = await chat(model);
      expect(res.status, model).toBe(410);
      const message = (await res.json()).error.message;
      expect(message).toContain("Cursor IDE is no longer supported");
      expect(message).toContain("Grok CLI");
    }
  });

  it("keeps a saved cursor connection, loads it, and routes nothing to it", async () => {
    await updateSettings({ requireApiKey: false });
    const saved = await createProviderConnectionUnscoped({
      provider: "cursor",
      authType: "oauth",
      name: "legacy cursor",
      accessToken: "legacy-token",
      refreshToken: "legacy-refresh",
      isActive: true,
    });
    const rows = await getProviderConnectionsUnscoped({ provider: "cursor" });
    expect(rows.map((r) => r.id)).toContain(saved.id);
    expect(groupRetiredConnections(rows)[0].connections.map((c) => c.id)).toContain(saved.id);

    expect(await getProviderCredentials("cursor")).toBeNull();
    expect(await getProviderCredentials("cu")).toBeNull();
    const res = await chat("cursor/default");
    expect(res.status).toBe(410);
    // Nothing deleted it.
    expect((await getProviderConnectionsUnscoped({ provider: "cursor" })).length).toBe(1);
  });
});

it("shows the retired-connection notice on the providers page", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
  const dir = "src/app/(dashboard)/dashboard/providers";
  expect(read(`${dir}/ProvidersListShell.js`)).toContain(
    "<RetiredConnectionsNotice connections={connections} onDeleted={refreshData} />",
  );
  const notice = read(`${dir}/components/RetiredConnectionsNotice.js`);
  expect(notice).toContain("groupRetiredConnections(connections)");
  // Deleting is the user's choice, behind a confirm dialog.
  expect(notice).toContain("<ConfirmDialog");
  expect(notice).toContain('{ method: "DELETE" }');
});

it("lets a saved combo advance past a cursor member to the next one", async () => {
  const msg = retiredProviderMessage("cu");
  expect(isModelScopedError(410, msg)).toBe(true);
  const tried = [];
  const res = await handleComboChat({
    body: {},
    models: ["cu/default", "openai/gpt-4o"],
    handleSingleModel: async (_body, model) => {
      tried.push(model);
      if (model === "cu/default") return chat(model);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    log: { info: () => {}, warn: () => {}, debug: () => {} },
  });
  expect(tried).toEqual(["cu/default", "openai/gpt-4o"]);
  expect(res.status).toBe(200);
});
