// YAN-1273: hot gateway reads sort in JS instead of SQL. The JS comparator
// must reproduce SQLite's own ORDER BY (BINARY collation) exactly.
import { describe, expect, it } from "vitest";
import { getAdapter } from "@/lib/db/driver.js";
import {
  compareSqliteValues,
  jsOrderIsExact,
  orderByColumns,
} from "@/lib/db/helpers/sqliteOrder.js";

const VALUES = [
  null,
  0,
  -1,
  2,
  10,
  1.5,
  -0.25,
  "",
  "a",
  "B",
  "b",
  "ab",
  "a b",
  "10",
  "9",
  "2026-10-03T00:00:00.000Z",
  "2026-10-03T00:00:00.001Z",
  "é",
  "z",
  "￿",
  "😀", // astral: above U+FFFF in UTF-8 byte order
  "",
];

describe("compareSqliteValues", () => {
  it("matches SQLite ORDER BY over mixed storage classes and text", async () => {
    const db = await getAdapter();
    db.exec("CREATE TEMP TABLE IF NOT EXISTS ord (i INTEGER PRIMARY KEY, v)");
    db.exec("DELETE FROM ord");
    for (const [i, v] of VALUES.entries()) db.run("INSERT INTO ord (i, v) VALUES (?, ?)", [i, v]);
    const sqlOrder = db.all("SELECT i FROM ord ORDER BY v ASC, i ASC").map((r) => r.i);
    const rows = db.all("SELECT i, v FROM ord");
    const jsOrder = [...rows].sort(orderByColumns("v", "i")).map((r) => r.i);
    expect(jsOrder).toEqual(sqlOrder);
    db.exec("DROP TABLE ord");
  });

  it("matches the combo ordering (sortOrder IS NULL, sortOrder, createdAt, id)", async () => {
    const db = await getAdapter();
    db.exec("CREATE TEMP TABLE IF NOT EXISTS co (id TEXT, sortOrder INTEGER, createdAt TEXT)");
    db.exec("DELETE FROM co");
    const rows = [
      ["c", null, "2026-01-02"],
      ["a", null, "2026-01-01"],
      ["b", 2, "2026-01-01"],
      ["d", 1, "2026-01-03"],
      ["e", 1, "2026-01-02"],
      ["f", 0, "2026-01-05"],
      ["g", 1, "2026-01-02"],
    ];
    for (const r of rows) db.run("INSERT INTO co (id, sortOrder, createdAt) VALUES (?, ?, ?)", r);
    const sqlOrder = db
      .all("SELECT id FROM co ORDER BY sortOrder IS NULL, sortOrder ASC, createdAt ASC, id ASC")
      .map((r) => r.id);
    const tail = orderByColumns("sortOrder", "createdAt", "id");
    const jsOrder = db
      .all("SELECT * FROM co")
      .sort(
        (x, y) =>
          compareSqliteValues(x.sortOrder == null ? 1 : 0, y.sortOrder == null ? 1 : 0) ||
          tail(x, y),
      )
      .map((r) => r.id);
    expect(jsOrder).toEqual(sqlOrder);
    db.exec("DROP TABLE co");
  });

  it("orders blobs by bytes, after text", () => {
    const a = Buffer.from([1, 2]);
    const b = Buffer.from([1, 2, 0]);
    expect(compareSqliteValues(a, b)).toBe(-1);
    expect(compareSqliteValues(b, a)).toBe(1);
    expect(compareSqliteValues("zzz", a)).toBe(-1);
    expect(compareSqliteValues(null, 0)).toBe(-1);
    expect(compareSqliteValues(5, "1")).toBe(-1);
  });

  it("flags integers JS cannot hold exactly, so callers keep the SQL ORDER BY", async () => {
    const db = await getAdapter();
    db.exec("CREATE TEMP TABLE IF NOT EXISTS big (id TEXT, sortOrder INTEGER, createdAt TEXT)");
    db.exec("DELETE FROM big");
    // 2^53 and 2^53+1 are distinct in SQLite but read back as the same JS number.
    db.exec("INSERT INTO big VALUES ('imported', 9007199254740992, '2026-02-01')");
    db.exec("INSERT INTO big VALUES ('new', 9007199254740993, '2026-01-01')");
    const rows = db.all("SELECT id, sortOrder, createdAt FROM big");
    expect(jsOrderIsExact(rows, ["sortOrder", "createdAt", "id"])).toBe(false);
    expect(jsOrderIsExact(rows, ["createdAt", "id"])).toBe(true);
    expect(jsOrderIsExact([{ n: Number.MAX_SAFE_INTEGER }, { n: null }], ["n"])).toBe(true);
    db.exec("DROP TABLE big");
  });
});
