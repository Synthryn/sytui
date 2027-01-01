import { startImmediate, startTimer, type Timer } from "../runtime/timers.ts";

/** How soon after a chunk the terminal is looked at again, and the share of the time since it after that. */
const FIRST_LOOK_MS = 10;
const LOOK_SHARE = 1 / 8;
/** No wait for the rest of a key is this long, so a longer silence proves nothing more. */
const LAST_LOOK_MS = 10_000;

const ESCAPE = 0x1b;

/** What stands after the last ESC of a chunk that left nothing open: a whole sequence, or the letter of an Alt key. */
const FINISHED =
  /^(?:\[[0-?]*[ -/]*[@-LN-~]|\[[0-?]+[ -/]*M|\[M[^]{3}|O[^]|[^[O\]P_^X])[ -~\r\n\t]*$/u;

/** Whether the rest of a key may still follow `input`; text leaves open what was open before it. */
export function leavesOpen(input: Uint8Array, wasOpen: boolean): boolean {
  const from = input.lastIndexOf(ESCAPE);
  const last = input.at(-1);
  if (last !== undefined && last >= 0x80) return true;
  if (from < 0) return wasOpen;
  return !FINISHED.test(
    Buffer.from(input.buffer, input.byteOffset + from + 1, input.byteLength - from - 1).toString(
      "latin1",
    ),
  );
}

/**
 * Knows until when the terminal had nothing more to give. A chunk is stamped when the app reads it:
 * in a busy app that is late, and the rest of a split key looks as if it had come long after its
 * first half. Only an event loop that turned and read nothing shows that the terminal was empty.
 */
export class InputSilence {
  readonly #now: () => number | undefined;
  readonly #isHeld: () => boolean;
  #arrivedAt: number | undefined;
  #emptyAt: number | undefined;
  #open = false;
  #look: Timer | null = null;
  #turn = 0;

  /** `isHeld`: whether the stream is paused; then an empty turn says nothing about the terminal. */
  constructor(now: () => number | undefined, isHeld: () => boolean) {
    this.#now = now;
    this.#isHeld = isHeld;
  }

  /** A chunk came at `at`: until when the terminal was seen empty since the one before it. */
  endedBy(input: Uint8Array | null, at: number | undefined): number | undefined {
    const emptyAt = this.#emptyAt;
    this.stop();
    this.#arrivedAt = at;
    this.#open = input === null || leavesOpen(input, this.#open);
    if (at !== undefined && this.#open) this.#lookAfter(FIRST_LOOK_MS);
    return emptyAt;
  }

  /**
   * The app waits for input again. It times a held Escape by itself then and looks at the terminal
   * before it decides, so a resting app is not woken for this.
   */
  rest(): void {
    this.#look?.cancel();
    this.#look = null;
    this.#turn += 1;
  }

  stop(): void {
    this.rest();
    this.#emptyAt = undefined;
  }

  #lookAfter(delayMs: number): void {
    const turn = this.#turn;
    this.#look = startTimer(
      () => {
        const at = this.#now();
        // Timers run before the event loop reads, and this after it.
        startImmediate(() => {
          if (turn !== this.#turn || at === undefined || this.#arrivedAt === undefined) return;
          if (!this.#isHeld()) this.#emptyAt = at;
          const silence = at - this.#arrivedAt;
          if (silence < LAST_LOOK_MS)
            this.#lookAfter(Math.max(FIRST_LOOK_MS, silence * LOOK_SHARE));
        });
      },
      delayMs,
      { unref: true },
    );
  }
}
