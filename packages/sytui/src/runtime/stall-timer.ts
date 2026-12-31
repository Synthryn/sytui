import { startEngineTimer, type Timer } from "./timers.ts";

const STEPS = 5;

/**
 * Runs `onStalled` once nothing has moved for `limitMs`. The time is counted in steps, so a turn
 * that blocks the event loop counts as one of them: an app at work does not stand still.
 */
export class StallTimer {
  readonly #stepMs: number;
  readonly #onStalled: () => void;
  readonly #start: typeof startEngineTimer;
  #left = STEPS;
  #timer: Timer;

  constructor(limitMs: number, onStalled: () => void, start = startEngineTimer) {
    this.#stepMs = limitMs / STEPS;
    this.#onStalled = onStalled;
    this.#start = start;
    this.#timer = this.#arm();
  }

  /** Something moved: the whole limit counts again, after the step that is running. */
  moved(): void {
    this.#left = STEPS + 1;
  }

  cancel(): void {
    this.#timer.cancel();
  }

  #arm(): Timer {
    return this.#start(
      () => {
        this.#left -= 1;
        if (this.#left > 0) this.#timer = this.#arm();
        else this.#onStalled();
      },
      this.#stepMs,
      { unref: true },
    );
  }
}
