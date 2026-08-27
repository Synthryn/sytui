import type { ComponentHostClock } from "./contracts.ts";

const MILLISECONDS_PER_SECOND = 1_000;
const MILLISECONDS_PER_MINUTE = 60_000;

/**
 * A small rolling-window counter used for host-owned extension quotas.
 * Entries are aggregated per operation so a noisy guest cannot grow an
 * unbounded per-event history.
 */
export class SlidingWindowRateLimit {
  readonly #clock: ComponentHostClock;
  readonly #limit: number;
  readonly #windowMs: number;
  #entries: Array<{ at: number; count: number }> = [];
  #total = 0;
  #lastNow = 0;

  constructor(clock: ComponentHostClock, limit: number, windowMs: number) {
    this.#clock = clock;
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  static perSecond(clock: ComponentHostClock, limit: number): SlidingWindowRateLimit {
    return new SlidingWindowRateLimit(clock, limit, MILLISECONDS_PER_SECOND);
  }

  static perMinute(clock: ComponentHostClock, limit: number): SlidingWindowRateLimit {
    return new SlidingWindowRateLimit(clock, limit, MILLISECONDS_PER_MINUTE);
  }

  hasCapacity(count = 1): boolean {
    if (!Number.isSafeInteger(count) || count < 0) return false;
    const now = this.#readNow();
    this.#prune(now);
    return count <= this.#limit - this.#total;
  }

  tryConsume(count: number): boolean {
    if (!Number.isSafeInteger(count) || count < 0) return false;
    if (count === 0) return true;
    const now = this.#readNow();
    this.#prune(now);
    if (count > this.#limit - this.#total) return false;
    this.#entries.push({ at: now, count });
    this.#total += count;
    return true;
  }

  get total(): number {
    const now = this.#readNow();
    this.#prune(now);
    return this.#total;
  }

  #readNow(): number {
    let now: number;
    try {
      now = this.#clock.now();
    } catch {
      return this.#lastNow;
    }
    if (!Number.isFinite(now)) return this.#lastNow;
    now = Math.max(0, now);
    if (now < this.#lastNow) return this.#lastNow;
    this.#lastNow = now;
    return now;
  }

  #prune(now: number): void {
    const cutoff = now - this.#windowMs;
    let firstLive = 0;
    while (firstLive < this.#entries.length) {
      const entry = this.#entries[firstLive];
      if (entry === undefined || entry.at > cutoff) break;
      this.#total -= entry.count;
      firstLive += 1;
    }
    if (firstLive !== 0) this.#entries = this.#entries.slice(firstLive);
  }
}
