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
function leavesOpen(input: Uint8Array, wasOpen: boolean): boolean {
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
  #chunks = 0;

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

  stop(): void {
    this.#look?.cancel();
    this.#look = null;
    this.#emptyAt = undefined;
    this.#chunks += 1;
  }

  #lookAfter(delayMs: number): void {
    const chunks = this.#chunks;
    this.#look = startTimer(
      () => {
        const at = this.#now();
        // Timers run before the event loop reads, and this after it.
        startImmediate(() => {
          if (chunks !== this.#chunks || at === undefined || this.#arrivedAt === undefined) return;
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
