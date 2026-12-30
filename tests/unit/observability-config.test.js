import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { initDb, updateSettings } from "@/lib/db/index.js";
import { getAdapter } from "@/lib/db/driver.js";
import { __test__ as requestDetailsTest } from "@/lib/db/repos/requestDetailsRepo.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

const ENV_KEYS = [
  "ENABLE_REQUEST_LOGS",
  "OBSERVABILITY_ENABLED",
  "OBSERVABILITY_MAX_RECORDS",
  "OBSERVABILITY_BATCH_SIZE",
  "OBSERVABILITY_FLUSH_INTERVAL_MS",
  "OBSERVABILITY_MAX_JSON_SIZE",
];

const savedEnv = {};

beforeEach(async () => {
  await initDb();
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  (await getAdapter()).run("DELETE FROM settings");
  requestDetailsTest.resetConfigCache();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  requestDetailsTest.resetConfigCache();
});

describe("requestDetailsRepo getObservabilityConfig (YAN-3928)", () => {
  it("uses settingsRepo defaults and ignores dead OBSERVABILITY_* env vars", async () => {
    process.env.OBSERVABILITY_ENABLED = "true";
    process.env.OBSERVABILITY_MAX_RECORDS = "42";
    process.env.OBSERVABILITY_BATCH_SIZE = "7";
    process.env.OBSERVABILITY_FLUSH_INTERVAL_MS = "1234";
    process.env.OBSERVABILITY_MAX_JSON_SIZE = "99";

    const config = await requestDetailsTest.getObservabilityConfig();
    expect(config).toEqual({
      enabled: false,
      maxRecords: 1000,
      batchSize: 20,
      flushIntervalMs: 5000,
      maxJsonSize: 5 * 1024,
    });
  });

  it("enables recording when either enableObservability or requestLogsEnabled is true", async () => {
    await updateSettings({ enableObservability: true, requestLogsEnabled: false });
    requestDetailsTest.resetConfigCache();
    expect((await requestDetailsTest.getObservabilityConfig()).enabled).toBe(true);

    await updateSettings({ enableObservability: false, requestLogsEnabled: true });
    requestDetailsTest.resetConfigCache();
    expect((await requestDetailsTest.getObservabilityConfig()).enabled).toBe(true);
  });

  it("lets ENABLE_REQUEST_LOGS override stored toggles while preserving stored limits", async () => {
    await updateSettings({
      enableObservability: false,
      requestLogsEnabled: false,
      observabilityMaxRecords: 500,
      observabilityBatchSize: 10,
      observabilityFlushIntervalMs: 2500,
      observabilityMaxJsonSize: 8,
    });
    process.env.ENABLE_REQUEST_LOGS = "TRUE";
    requestDetailsTest.resetConfigCache();

    expect(await requestDetailsTest.getObservabilityConfig()).toEqual({
      enabled: true,
      maxRecords: 500,
      batchSize: 10,
      flushIntervalMs: 2500,
      maxJsonSize: 8 * 1024,
    });

    await updateSettings({ enableObservability: true, requestLogsEnabled: true });
    process.env.ENABLE_REQUEST_LOGS = "false";
    requestDetailsTest.resetConfigCache();

    expect(await requestDetailsTest.getObservabilityConfig()).toEqual({
      enabled: false,
      maxRecords: 500,
      batchSize: 10,
      flushIntervalMs: 2500,
      maxJsonSize: 8 * 1024,
    });
    process.env.ENABLE_REQUEST_LOGS = "";
    requestDetailsTest.resetConfigCache();
    expect((await requestDetailsTest.getObservabilityConfig()).enabled).toBe(false);
  });

  it("does not ship any OBSERVABILITY_* env vars in .env.example", () => {
    const envExample = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
    expect(envExample).not.toMatch(/OBSERVABILITY_/);
  });
});
