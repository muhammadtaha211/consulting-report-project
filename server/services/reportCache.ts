// In-memory cache for generated reports (the README's bonus).
//
// The DB is static and the news API rotates through a few articles per
// company, so the same inputs come back often. Same inputs -> same prompt ->
// reuse the report instead of paying for another LLM call. Pending generations
// are cached too, so two identical requests in flight share a single LLM call.
// Failed generations are not cached, so the next request retries.

interface CacheEntry {
  value: Promise<string>;
  expiresAt: number;
}

export interface ReportCacheOptions {
  /** How long a report stays reusable. Default: 24 hours. */
  ttlMs?: number;
  /** Oldest entries are evicted beyond this size. Default: 500. */
  maxEntries?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

export class ReportCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor({
    ttlMs = 24 * 60 * 60 * 1000,
    maxEntries = 500,
    now = Date.now,
  }: ReportCacheOptions = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  /** Returns the cached report for `key`, or creates (and caches) it once. */
  async getOrCreate(
    key: string,
    create: () => Promise<string>
  ): Promise<{ value: string; cached: boolean }> {
    const existing = this.entries.get(key);
    if (existing && existing.expiresAt > this.now()) {
      return { value: await existing.value, cached: true };
    }

    const entry: CacheEntry = {
      value: Promise.resolve().then(create),
      expiresAt: this.now() + this.ttlMs,
    };
    this.entries.delete(key); // re-insert so Map order stays oldest-first
    this.entries.set(key, entry);
    this.evictOverflow();

    try {
      return { value: await entry.value, cached: false };
    } catch (error) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    }
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) return;
      this.entries.delete(oldestKey);
    }
  }
}
