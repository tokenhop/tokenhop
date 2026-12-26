import { createHash } from "node:crypto";

// Map with LRU eviction and optional expiry sweep on write.
// Per-workspace rotation keys and credential/DNS caches would otherwise grow
// without bound; evicting a cold entry only restarts rotation or re-fetches.
class BoundedMap extends Map {
  constructor(cap, options = {}) {
    super();
    this.cap = typeof cap === "number" && Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 0;
    this.isExpired = typeof options?.isExpired === "function" ? options.isExpired : null;
  }

  sweep(now = Date.now()) {
    if (!this.isExpired) return 0;
    let removed = 0;
    for (const [key, value] of super.entries()) {
      if (this.isExpired(value, now)) {
        super.delete(key);
        removed++;
      }
    }
    return removed;
  }

  peek(key) {
    return super.get(key);
  }

  get(key) {
    if (!super.has(key)) return undefined;
    const value = super.get(key);
    if (this.isExpired?.(value, Date.now())) {
      super.delete(key);
      return undefined;
    }
    super.delete(key);
    super.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.isExpired) this.sweep();
    if (this.cap <= 0) {
      super.clear();
      return this;
    }
    super.delete(key);
    super.set(key, value);
    while (this.size > this.cap) super.delete(this.keys().next().value);
    return this;
  }
}

export function boundedMap(cap, options) {
  return new BoundedMap(cap, options);
}

// Hash a raw credential before using it as a Map key so rotated tokens and API
// keys are never retained in heap memory.
export function hashCacheKey(secret) {
  return createHash("sha256").update(String(secret)).digest("hex");
}
