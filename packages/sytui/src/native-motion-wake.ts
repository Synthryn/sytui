import { startTimer, type Timer } from "./runtime/timers.ts";
import type { NativeAppliedCommit } from "./host/index.ts";

/** How soon a held wake asks again. */
const HELD_RETRY_MILLIS = 25;

/**
 * Schedules the next transition or animation frame only while the last applied commit reports a
 * wake delay. The delay counts from the intended time of the wake that produced that commit, so
 * render and apply time is not added to every interval; a late frame rebases to now. A wake the
 * native session holds back asks again until it is let through.
 */
export class NativeMotionWake {
  readonly #live: () => boolean;
  readonly #wake: () => void;
  readonly #held: () => boolean;
  #timer: Timer | null = null;
  #anchor: number | null = null;

  constructor(live: () => boolean, wake: () => void, held: () => boolean) {
    this.#live = live;
    this.#wake = wake;
    this.#held = held;
  }

  schedule(commit: Pick<NativeAppliedCommit, "motionWakeDelayMicros"> | null): void {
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
    this.#start(due, millis);
  }

  #start(due: number, millis: number): void {
    this.#timer = startTimer(
      () => {
        this.#timer = null;
        if (!this.#live()) return;
        if (this.#held()) {
          this.#start(performance.now() + HELD_RETRY_MILLIS, HELD_RETRY_MILLIS);
          return;
        }
        this.#anchor = due;
        this.#wake();
      },
      millis,
      { unref: true },
    );
  }
}
