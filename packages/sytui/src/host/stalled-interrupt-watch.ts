import { isCtrlCInterruptKey } from "../interrupt-key.ts";
import { startEngineTimer, type Timer } from "../runtime/timers.ts";
import { TerminalInputDecoder } from "./terminal-input-decoder.ts";

/** Input unread for this long means the frame ahead of it is stuck, not slow. */
const STALLED_INPUT_MS = 750;

interface UnreadChunk {
  readonly bytes: string | Uint8Array;
  readonly atMs: number;
}

/**
 * Finds a Ctrl+C that the app cannot read. Input is parsed by the worker that writes frames, so a
 * terminal that stops reading output also stops input; without this the app could not be quit.
 */
export class StalledInterruptWatch {
  readonly #onInterrupt: () => void;
  #unread: UnreadChunk[] = [];
  #timer: Timer | undefined;

  constructor(onInterrupt: () => void) {
    this.#onInterrupt = onInterrupt;
  }

  accept(chunk: unknown): void {
    if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) return;
    this.#unread.push({ bytes: chunk, atMs: performance.now() });
    this.#timer ??= this.#arm();
  }

  /** A read finished. Chunks already read may stay while others wait: a quit is requested once. */
  settle(inputWaiting: boolean): void {
    this.#timer?.cancel();
    this.#timer = inputWaiting ? this.#arm() : undefined;
    if (!inputWaiting) this.#unread = [];
  }

  close(): void {
    this.settle(false);
  }

  #arm(): Timer {
    return startEngineTimer(
      () => {
        this.#timer = undefined;
        if (this.#holdsInterrupt()) {
          this.close();
          this.#onInterrupt();
        }
      },
      STALLED_INPUT_MS,
      { unref: true },
    );
  }

  #holdsInterrupt(): boolean {
    const decoder = new TerminalInputDecoder();
    return this.#unread.some(({ bytes, atMs }) =>
      decoder
        .feed(bytes, { atMs })
        .events.some((event) => event.type === "key" && isCtrlCInterruptKey(event)),
    );
  }
}
