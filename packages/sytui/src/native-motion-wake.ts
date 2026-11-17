import { startTimer, type Timer } from "./runtime/timers.ts";
import type { NativeAppliedCommit } from "./host/index.ts";

/**
 * Native evaluates transitions and animations; the next frame is scheduled only while the last
 * applied commit reports a wake delay, so an idle session schedules nothing. A timer that fires
 * after disposal does nothing and is unref'd, so it never keeps the process alive.
 *
 * The reported delay is relative to the previous frame, but the commit that reports it lands after
 * the wake, the render, and the native apply. Counting it from the commit would add that work to
 * every interval, so a wake-driven frame is scheduled from the intended time of the wake that
 * produced it. A frame already late is rebased to now (no catch-up burst).
 */
export class NativeMotionWake {
  readonly #live: () => boolean;
  readonly #wake: () => void;
  #timer: Timer | null = null;
  /** Intended time (ms) of the last wake that fired; consumed by the next schedule. */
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
