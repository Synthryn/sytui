import { isCtrlCInterruptKey } from "./interrupt-key.ts";
import { StallTimer } from "../runtime/stall-timer.ts";
import type { startEngineTimer } from "../runtime/timers.ts";
import { TerminalInputDecoder } from "./terminal-input-decoder.ts";

/** Nothing read, handled or drawn for this long means that what is ahead is stuck, not slow. */
const STALLED_INPUT_MS = 750;

interface UnreadChunk {
  readonly bytes: string | Uint8Array;
  readonly atMs: number;
}

/**
 * Finds a Ctrl+C that the app cannot read. Input is parsed by the worker that writes frames, so a
 * terminal that stops reading output also stops input; without this the app could not be quit.
 * It ends the app, as nothing in it can take the key. An app that reads on, but has too much before
 * the key, gets the key itself: see `InterruptOvertaking`.
 */
export class StalledInterruptWatch {
  readonly #onInterrupt: () => void;
  readonly #start: typeof startEngineTimer | undefined;
  #unread: UnreadChunk[] = [];
  #timer: StallTimer | undefined;

  constructor(onInterrupt: () => void, start?: typeof startEngineTimer) {
    this.#onInterrupt = onInterrupt;
    this.#start = start;
  }

  accept(chunk: unknown): void {
    if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) return;
    this.#unread.push({ bytes: chunk, atMs: performance.now() });
    this.#timer ??= this.#arm();
  }

  /** A key was handled or a frame drawn: a slow app gets to the Ctrl+C itself. */
  moved(): void {
    this.#timer?.moved();
  }

  /** The app asks for more. Chunks it has had may stay while others wait: a quit is requested once. */
  settle(inputWaiting: boolean): void {
    this.#timer?.cancel();
    this.#timer = inputWaiting ? this.#arm() : undefined;
    if (!inputWaiting) this.#unread = [];
  }

  close(): void {
    this.settle(false);
  }

  #arm(): StallTimer {
    return new StallTimer(
      STALLED_INPUT_MS,
      () => {
        this.#timer = undefined;
        if (this.#holdsInterrupt()) {
          this.close();
          this.#onInterrupt();
        }
      },
      this.#start,
    );
  }

  #holdsInterrupt(): boolean {
    const decoder = new TerminalInputDecoder();
    for (const { bytes, atMs } of this.#unread) {
      // The parser gives back what was too much for one turn.
      for (let rest = bytes; rest.length > 0;) {
        const fed = decoder.feed(rest, { atMs });
        if (fed.events.some((event) => event.type === "key" && isCtrlCInterruptKey(event))) {
          return true;
        }
        rest = fed.remainder;
      }
    }
    return false;
  }
}
