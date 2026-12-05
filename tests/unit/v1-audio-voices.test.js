// The voices route enforces requireApiKey against the isolated legacy DB and
// lists voices directly without fetching the login-gated media providers API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAdapter } from "@/lib/db/driver.js";

vi.mock("open-sse/handlers/ttsCore.js", () => ({
  VOICE_FETCHERS: {
    "edge-tts": async () => [
      { ShortName: "en-US-AvaNeural", FriendlyName: "Ava", Locale: "en-US", Gender: "Female" },
    ],
  },
}));

const { GET: getVoices } = await import("@/app/api/v1/audio/voices/route.js");

const NOW = "2026-10-04T00:00:00.000Z";
const req = (headers = {}) =>
  new Request("http://localhost/v1/audio/voices?provider=edge-tts", { headers });

beforeEach(async () => {
  const db = await getAdapter();
  db.run("INSERT OR REPLACE INTO settings(id,data) VALUES (1, ?)", [
    JSON.stringify({ requireApiKey: true }),
  ]);
  // Force legacy storage: no hashed markers, legacy-shape apiKeys table.
  db.run("DELETE FROM _meta WHERE key IN ('apiKeysHashedVersion','apiKeysHashKid')");
  db.exec("DROP TABLE IF EXISTS apiKeys");
  db.exec(`CREATE TABLE apiKeys (
    id TEXT PRIMARY KEY, key TEXT UNIQUE, name TEXT, machineId TEXT,
    isActive INTEGER NOT NULL DEFAULT 1, createdAt TEXT NOT NULL)`);
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt) VALUES (?, ?, ?, ?, ?, ?)`,
    ["legacy1", "sk-good", "test", null, 1, NOW],
  );
});

describe("GET /v1/audio/voices", () => {
  it("returns 401 without a key", async () => {
    const res = await getVoices(req());
    expect(res.status).toBe(401);
  });

  it("lists voices in-process with a valid key", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await getVoices(req({ "x-api-key": "sk-good" }));
    expect(res.status).toBe(200);
    expect((await res.json()).data[0].model).toBe("edge-tts/en-US-AvaNeural");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
