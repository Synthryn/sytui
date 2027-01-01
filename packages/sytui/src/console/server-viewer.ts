import type { Socket } from "node:net";
import type { Timer } from "../runtime/timers.ts";
import type { ConsoleClock } from "./log-clock.ts";
import { CONSOLE_LIMITS, CONSOLE_VERSION, type AnswerRecord } from "./schema.ts";

/** How much is handed to the socket at once, so that a slow reader is seen to read. */
const PIECE = 65_536;

export function lineOf(record: AnswerRecord): string {
  return `${JSON.stringify(record)}\n`;
}

/**
 * What one viewer still has to get. It writes only what the socket takes and never waits: what a
 * slow reader has no room for is dropped, and one that reads nothing is cut off.
 */
export class Viewer {
  readonly #socket: Socket;
  readonly #clock: ConsoleClock;
  #answer: Buffer = Buffer.alloc(0);
  readonly #lines: { readonly text: string; readonly bytes: number }[] = [];
  #lineBytes = 0;
  #dropped = 0;
  #blocked = false;
  #ending = false;
  #slow: Timer | null = null;

  constructor(socket: Socket, clock: ConsoleClock) {
    this.#socket = socket;
    this.#clock = clock;
    socket.on("drain", () => {
      this.#blocked = false;
      this.#slow?.cancel();
      this.#pump();
    });
    socket.once("finish", () => socket.destroy());
    socket.once("close", () => this.#slow?.cancel());
  }

  /** The answer itself; it is never shortened. */
  answer(lines: readonly string[]): void {
    this.#answer = Buffer.from(lines.join(""));
    this.#pump();
  }

  /** A record that came after the answer. */
  push(record: AnswerRecord): void {
    const text = lineOf(record);
    const bytes = Buffer.byteLength(text);
    this.#lines.push({ text, bytes });
    this.#lineBytes += bytes;
    while (this.#lineBytes > CONSOLE_LIMITS.queueBytes) {
      const oldest = this.#lines.shift();
      if (oldest === undefined) break;
      this.#lineBytes -= oldest.bytes;
      this.#dropped += 1;
    }
    this.#pump();
  }

  /** Nothing follows what is queued now. */
  end(): void {
    this.#ending = true;
    this.#pump();
  }

  #next(): Buffer | string | null {
    if (this.#answer.length > 0) {
      const piece = this.#answer.subarray(0, PIECE);
      this.#answer = this.#answer.subarray(PIECE);
      return piece;
    }
    // The dropped ones were older than all that is still queued.
    if (this.#dropped > 0) {
      const count = this.#dropped;
      this.#dropped = 0;
      return lineOf({ v: CONSOLE_VERSION, type: "dropped", count });
    }
    const line = this.#lines.shift();
    if (line === undefined) return null;
    this.#lineBytes -= line.bytes;
    return line.text;
  }

  #pump(): void {
    while (!this.#blocked && !this.#socket.writableEnded && !this.#socket.destroyed) {
      const piece = this.#next();
      if (piece === null) {
        if (!this.#ending) return;
        this.#socket.end();
      } else {
        this.#blocked = !this.#socket.write(piece);
      }
      if (this.#blocked || this.#socket.writableEnded) this.#watch();
    }
  }

  #watch(): void {
    this.#slow?.cancel();
    this.#slow = this.#clock.after(CONSOLE_LIMITS.slowReaderMs, () => this.#socket.destroy());
  }
}
