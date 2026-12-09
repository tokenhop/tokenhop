// YAN-1243: give freed pages back to the OS in small steps. Databases created
// with `auto_vacuum = INCREMENTAL` (set first in PRAGMA_SQL, so every new
// database gets it) can shrink with `incremental_vacuum(N)`, which only moves N
// free pages to the end of the file and truncates. Each step is short and the
// event loop gets a turn between steps, so the gateway never sees a long block
// the way a full VACUUM would cause. Databases created before this change stay
// in auto_vacuum NONE (switching needs one full VACUUM), and this is a no-op
// for them.

const AUTO_VACUUM_INCREMENTAL = 2;
export const INCREMENTAL_VACUUM_PAGES_PER_STEP = 256;
export const INCREMENTAL_VACUUM_MAX_STEPS = 64;

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

function pragmaNumber(db, name) {
  const row = db.get(`PRAGMA ${name}`);
  const value = row ? Number(Object.values(row)[0]) : NaN;
  return Number.isFinite(value) ? value : null;
}

/**
 * Reclaim free pages in steps of `pagesPerStep`, yielding between steps, until
 * none are left or `maxSteps` ran. Never throws; returns what happened.
 * @param {{ exec: Function, get: Function }} db adapter
 * @param {{ pagesPerStep?: number, maxSteps?: number }} [opts]
 * @returns {Promise<{ mode: number|null, freedPages: number, steps: number, remainingPages: number|null }>}
 */
export async function incrementalVacuum(db, opts = {}) {
  const pagesPerStep = opts.pagesPerStep ?? INCREMENTAL_VACUUM_PAGES_PER_STEP;
  const maxSteps = opts.maxSteps ?? INCREMENTAL_VACUUM_MAX_STEPS;
  const result = { mode: null, freedPages: 0, steps: 0, remainingPages: null };
  try {
    result.mode = pragmaNumber(db, "auto_vacuum");
    if (result.mode !== AUTO_VACUUM_INCREMENTAL) return result;
    let free = pragmaNumber(db, "freelist_count") ?? 0;
    while (free > 0 && result.steps < maxSteps) {
      db.exec(`PRAGMA incremental_vacuum(${Math.max(1, Math.floor(pagesPerStep))})`);
      result.steps += 1;
      const next = pragmaNumber(db, "freelist_count") ?? 0;
      result.freedPages += Math.max(0, free - next);
      if (next >= free) {
        free = next;
        break; // no progress: stop instead of spinning
      }
      free = next;
      await yieldToLoop();
    }
    result.remainingPages = free;
  } catch (e) {
    console.warn("[DB] incremental vacuum failed:", e?.message);
  }
  return result;
}
