// YAN-1273: SQLite's default `ORDER BY` ordering, in JS, for hot gateway reads.
// On better-sqlite3 3.54 an ORDER BY that needs a temp B-tree costs ~20-30 µs
// per run even for zero or one row, so per-request reads fetch unordered and
// sort here. Exact for BINARY-collated columns (no COLLATE clause): storage
// class first (NULL < INTEGER/REAL < TEXT < BLOB), numbers numerically, TEXT
// and BLOB by memcmp. JS compares strings by UTF-16 unit, UTF-8 memcmp is
// code point order; the two differ only for a surrogate against U+E000-U+FFFF.
// INTEGERs beyond ±2^53 read back rounded, so callers check `jsOrderIsExact`
// first and keep the SQL ORDER BY for those rows.

const isBlob = (v) => v instanceof Uint8Array;

function storageClass(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number" || typeof v === "bigint") return 1;
  if (typeof v === "string") return 2;
  if (isBlob(v)) return 3;
  return 2; // anything else is bound as text
}

const isSurrogate = (u) => u >= 0xd800 && u <= 0xdfff;

function compareText(a, b) {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    const xs = isSurrogate(x);
    if (xs !== isSurrogate(y)) return xs ? 1 : -1; // astral code point sorts above any BMP one
    return x < y ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

function compareBlob(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

/** Compare two column values the way SQLite's `ORDER BY col ASC` does (BINARY collation). */
export function compareSqliteValues(a, b) {
  const ca = storageClass(a);
  const cb = storageClass(b);
  if (ca !== cb) return ca < cb ? -1 : 1;
  if (ca === 0) return 0;
  if (ca === 1) return a < b ? -1 : a > b ? 1 : 0;
  if (ca === 3) return compareBlob(a, b);
  return compareText(String(a), String(b));
}

/** Comparator for `ORDER BY c1 ASC, c2 ASC, ...` over row objects. */
export function orderByColumns(...columns) {
  return (x, y) => {
    for (const c of columns) {
      const r = compareSqliteValues(x[c], y[c]);
      if (r !== 0) return r;
    }
    return 0;
  };
}

/**
 * False when some sort-key value is a number JS may have rounded (beyond
 * ±2^53): two distinct stored INTEGERs could compare equal here. Callers then
 * use the SQL ORDER BY for those rows.
 */
export function jsOrderIsExact(rows, columns) {
  for (const row of rows)
    for (const c of columns) {
      const v = row[c];
      if (typeof v === "number" && Math.abs(v) > Number.MAX_SAFE_INTEGER) return false;
    }
  return true;
}
