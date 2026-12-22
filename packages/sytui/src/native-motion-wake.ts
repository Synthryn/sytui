import { startTimer, type Timer } from "./runtime/timers.ts";
import type { NativeAppliedCommit } from "./host/index.ts";

/**
 * Schedules the next transition or animation frame only while the last applied commit reports a
 * wake delay. The delay counts from the intended time of the wake that produced that commit, so
 * render and apply time is not added to every interval; a late frame rebases to now.
 */
export class NativeMotionWake {
  readonly #live: () => boolean;
  readonly #wake: () => void;
  #timer: Timer | null = null;
  #anchor: number | null = null;

  constructor(live: () => boolean, wake: () => void) {
    this.#live = live;
    this.#wake = wake;
  }

  schedule(commit: NativeAppliedCommit | null): void {
    this.#timer?.cancel();
    this.#timer = null;
    const anchor = this.#anchor;
    this.#anchor = null;
    const delay = commit?.motionWakeDelayMicros;
    if (delay === undefined || !this.#live()) return;
    const interval = Number(delay) / 1000;
    const now = performance.now();
    // An anchor older than two intervals belongs to an earlier wake, not this commit.
    const base = anchor !== null && now - anchor < 2 * interval ? anchor : now;
    const due = Math.max(now, base + interval);
    const millis = Math.min(2_147_483_647, Math.max(1, Math.ceil(due - now)));
    this.#timer = startTimer(
      () => {
        this.#timer = null;
        this.#anchor = due;
        if (this.#live()) this.#wake();
      },
      millis,
      { unref: true },
    );
  }
}
