// YAN-1274: the Gemini native route (/v1beta/models/...) on its text path
// (handleChat underneath) gets the same disabled-model guarantees as chat:
// - each credential-state code from the disabled check is a 503 with zero
//   upstream calls, for a single model and for a combo;
// - a combo member whose disabled gate answers 503 is skipped (transient
//   fallback) and the next member serves the request;
// - a disabled combo member (404, model-scoped) is skipped the same way.
// The TTS forward path keeps its own matrix in gateway-key-gemini-disabled-live.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { executeMock, disabledHook } = vi.hoisted(() => {
  process.env.TOKENHOP_MULTI_USER = "on";
  return { executeMock: vi.fn(), disabledHook: { fn: null } };
});

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({ execute: executeMock }),
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  notifyRequestLogsEnabled: vi.fn(),
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(),
    logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(),
    logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(),
    logError: vi.fn(),
  }),
}));
vi.mock("@/lib/db/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetailUnscoped: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/gatewayResources.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getGatewayDisabled: (...a) => {
      disabledHook.fn?.();
      return actual.getGatewayDisabled(...a);
    },
  };
});

import { getAdapter } from "@/lib/db/driver.js";
import { getProviderAlias } from "@/shared/constants/providers.js";
import { NOW, TOKEN, ok, seedLeafDb } from "../helpers/budgetLeafFixture.js";

const { POST } = await import("../../src/app/api/v1beta/models/[...path]/route.js");

const STATE_CODES = [
  "KEY_MISMATCH",
  "CREDENTIAL_STATE_INVALID",
  "CREDENTIAL_MAINTENANCE_POISONED",
  "API_KEY_STATE_INVALID",
];
const COMBO = "gem-native-combo";
const FIRST = "gpt-4o";
const SECOND = "gpt-4o-mini";

function native(model) {
  const modelPath = `${model}:generateContent`;
  return POST(
    new Request(`http://localhost/v1beta/models/${modelPath}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
    }),
    { params: Promise.resolve({ path: modelPath.split("/") }) },
  );
}

const stateError = (code) => Object.assign(new Error(code), { code });
const servedModels = () => executeMock.mock.calls.map(([arg]) => arg?.model);

let db;

beforeEach(async () => {
  db = await getAdapter();
  seedLeafDb(db);
  db.exec("DELETE FROM kv WHERE scope = 'disabledModels'");
  db.run(
    "INSERT INTO combos(id,name,kind,models,workspaceId,createdAt,updatedAt) VALUES (?, ?, 'llm', ?, 'w1', ?, ?)",
    [`combo-${COMBO}`, COMBO, JSON.stringify([`openai/${FIRST}`, `openai/${SECOND}`]), NOW, NOW],
  );
  executeMock.mockReset();
  executeMock.mockImplementation(async () => ok());
  disabledHook.fn = null;
});

afterAll(() => {
  delete process.env.TOKENHOP_MASTER_KEY;
  delete process.env.TOKENHOP_PEER_TOKEN;
  delete process.env.TOKENHOP_MULTI_USER;
});

describe("gemini native text path: credential-state errors fail closed", () => {
  for (const code of STATE_CODES) {
    it(`${code}: single model is 503 with no upstream call`, async () => {
      disabledHook.fn = () => {
        throw stateError(code);
      };
      const res = await native(`openai/${FIRST}`);
      expect(res.status).toBe(503);
      expect(executeMock).not.toHaveBeenCalled();
    });

    it(`${code}: every combo member gated is 503 with no upstream call`, async () => {
      disabledHook.fn = () => {
        throw stateError(code);
      };
      const res = await native(COMBO);
      expect(res.status).toBe(503);
      expect(executeMock).not.toHaveBeenCalled();
    });
  }
});

describe("gemini native text path: combo fallback around the disabled gate", () => {
  it("a member-level 503 from the gate advances to the next member", async () => {
    // Only the first member's gate hits the state error; it then recovers.
    let calls = 0;
    disabledHook.fn = () => {
      calls += 1;
      if (calls === 1) throw stateError("CREDENTIAL_STATE_INVALID");
    };
    const res = await native(COMBO);
    expect(res.status).toBe(200);
    expect(servedModels()).toEqual([SECOND]);
  });

  it("a disabled member (404) advances to the next member", async () => {
    db.run("INSERT INTO kv(scope, key, value) VALUES('disabledModels', ?, ?)", [
      `ws:w1/${getProviderAlias("openai")}`,
      JSON.stringify([FIRST]),
    ]);
    const res = await native(COMBO);
    expect(res.status).toBe(200);
    expect(servedModels()).toEqual([SECOND]);
  });
});
