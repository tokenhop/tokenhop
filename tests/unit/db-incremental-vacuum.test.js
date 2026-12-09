// YAN-1243: new databases use auto_vacuum INCREMENTAL, and compaction gives
// freed pages back in small, bounded steps. Runs on the per-file temp DATA_DIR
// database (tests/setup), never a real one.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAdapter } from "@/lib/db/driver.js";
import { incrementalVacuum } from "@/lib/db/compaction.js";
import { PRAGMA_SQL } from "@/lib/db/schema.js";

const pragma = (db, name) => Number(Object.values(db.get(`PRAGMA ${name}`))[0]);

async function freePages(db) {
  db.exec("CREATE TABLE IF NOT EXISTS vacuum_scratch(id INTEGER PRIMARY KEY, blob TEXT)");
  const filler = "x".repeat(4000);
  db.transaction(() => {
    for (let i = 0; i < 400; i++) db.run("INSERT INTO vacuum_scratch(blob) VALUES(?)", [filler]);
  });
  db.run("DELETE FROM vacuum_scratch");
  return pragma(db, "freelist_count");
}

afterEach(async () => {
  const db = await getAdapter();
  db.exec("DROP TABLE IF EXISTS vacuum_scratch");
});

describe("auto_vacuum mode", () => {
  it("sets INCREMENTAL before any other pragma so a new database picks it up", () => {
    expect(PRAGMA_SQL.trim().split("\n")[0]).toBe("PRAGMA auto_vacuum = INCREMENTAL;");
  });

  it("creates the database in INCREMENTAL mode", async () => {
    expect(pragma(await getAdapter(), "auto_vacuum")).toBe(2);
  });
});

describe("incrementalVacuum", () => {
  it("stops after maxSteps, freeing at most pagesPerStep pages per step", async () => {
    const db = await getAdapter();
    const before = await freePages(db);
    expect(before).toBeGreaterThan(20);

    const result = await incrementalVacuum(db, { pagesPerStep: 5, maxSteps: 3 });
    expect(result).toMatchObject({ mode: 2, steps: 3, freedPages: 15 });
    expect(result.remainingPages).toBe(before - 15);
  });

  it("releases every free page and shrinks the database when allowed to finish", async () => {
    const db = await getAdapter();
    await freePages(db);
    const pagesBefore = pragma(db, "page_count");

    const result = await incrementalVacuum(db, { pagesPerStep: 64, maxSteps: 1000 });
    expect(result.remainingPages).toBe(0);
    expect(pragma(db, "freelist_count")).toBe(0);
    expect(pragma(db, "page_count")).toBe(pagesBefore - result.freedPages);
  });

  it("yields to the event loop between steps", async () => {
    const db = await getAdapter();
    await freePages(db);
    let ticks = 0;
    const tick = () => {
      ticks += 1;
      if (ticks < 100) setImmediate(tick);
    };
    setImmediate(tick);
    const result = await incrementalVacuum(db, { pagesPerStep: 2, maxSteps: 5 });
    expect(result.steps).toBe(5);
    expect(ticks).toBeGreaterThanOrEqual(4);
  });

  it("is a no-op for a database left in auto_vacuum NONE", async () => {
    const exec = vi.fn();
    const db = { get: (sql) => (/auto_vacuum/.test(sql) ? { auto_vacuum: 0 } : {}), exec };
    await expect(incrementalVacuum(db)).resolves.toEqual({
      mode: 0,
      freedPages: 0,
      steps: 0,
      remainingPages: null,
    });
    expect(exec).not.toHaveBeenCalled();
  });

  it("stops when a step frees nothing and never throws", async () => {
    const exec = vi.fn();
    const stuck = {
      get: (sql) => (/auto_vacuum/.test(sql) ? { auto_vacuum: 2 } : { freelist_count: 7 }),
      exec,
    };
    await expect(incrementalVacuum(stuck)).resolves.toMatchObject({ steps: 1, remainingPages: 7 });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = {
      get: () => {
        throw new Error("disk I/O");
      },
      exec,
    };
    await expect(incrementalVacuum(broken)).resolves.toMatchObject({ steps: 0, freedPages: 0 });
    warn.mockRestore();
  });
});
