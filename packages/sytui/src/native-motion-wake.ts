import type { NativeAppliedCommit } from "@sytui/host-node";

/**
 * Native evaluates transitions and animations; the next frame is scheduled only while the last
 * applied commit reports a wake delay, so an idle session schedules nothing. A timer that fires
 * after disposal does nothing and is unref'd, so it never keeps the process alive.
 */
export class NativeMotionWake {
  readonly #live: () => boolean;
  readonly #wake: () => void;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(live: () => boolean, wake: () => void) {
    this.#live = live;
    this.#wake = wake;
  }

  schedule(commit: NativeAppliedCommit | null): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const delay = commit?.motionWakeDelayMicros;
    if (delay === undefined || !this.#live()) return;
    const millis = Math.min(2_147_483_647, Math.max(1, Math.ceil(Number(delay) / 1000)));
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (this.#live()) this.#wake();
    }, millis);
    this.#timer.unref();
  }
}
