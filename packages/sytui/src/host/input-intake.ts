import { startEngineTimer } from "../runtime/timers.ts";

/** A terminal that gave this much at once may have more: macOS keeps 1 KB for the app, Linux 4 KB. */
const FULL_CHUNK_BYTES = 1_000;
const STEP_MS = 1;
const MIN_STEPS = 10;
/** A terminal needs a moment to fill up again: only so many steps without a chunk are its end. */
const QUIET_STEPS = 5;
/** Of the time the app worked on its last input, so that a flood without end costs it no more. */
const SHARE = 1 / 4;

/**
 * Takes in what a terminal still has behind a full chunk. Node reads a terminal once per turn of
 * the event loop, and a busy app turns rarely: the rest would stay in the terminal, and with it a
 * Ctrl+C that nobody can see there. While no input is handled, the loop turns with every chunk.
 */
export class InputIntake {
  readonly #start: typeof startEngineTimer;
  #more = false;

  constructor(start = startEngineTimer) {
    this.#start = start;
  }

  /** Whether a full chunk came since the last time all was taken in. */
  get due(): boolean {
    return this.#more;
  }

  arrived(bytes: number): void {
    if (bytes >= FULL_CHUNK_BYTES) this.#more = true;
  }

  /**
   * Resolves once the terminal has no more, or after a share of `busyMs`. Steps are counted, so a
   * turn that other work makes long is only one.
   */
  run(busyMs: number): Promise<void> {
    return new Promise((resolve) => {
      let left = Math.max(MIN_STEPS, Math.floor((busyMs * SHARE) / STEP_MS));
      let quiet = 0;
      const step = (): void => {
        quiet = this.#more ? 0 : quiet + 1;
        if (quiet === QUIET_STEPS || left === 0) {
          resolve();
          return;
        }
        left -= 1;
        this.#more = false;
        this.#start(step, STEP_MS);
      };
      step();
    });
  }
}
