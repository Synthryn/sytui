import { encode } from "./captured-bytes.ts";
import type { RowsUnderway } from "./inline-screen.ts";
import { type HeldBytes, MAX_HELD_BYTES, plainRow } from "./held-output.ts";

/** Where a split footer's rows go. */
export type CaptureRoute = (
  rows: readonly string[],
  underway: RowsUnderway,
) => void | Promise<void>;

interface SentRows extends RowsUnderway {
  readonly text: string;
  /** The terminal was given back after these, so they are on screen though not yet settled. */
  written: boolean;
}

/**
 * What a split footer's captured output is on the way to the rows above it: held until a route is
 * set, then sent a line at a time.
 */
export class CapturedRows {
  route: CaptureRoute | "ended" | null = null;
  readonly #held: HeldBytes;
  readonly #decoder = new TextDecoder();
  readonly #unsettled = new Set<SentRows>();
  #routed: Promise<void> = Promise.resolve();
  /** The line with no newline yet, cut to what can still be printed of it. */
  #partial: string[] = [];
  #partialLength = 0;

  constructor(held: HeldBytes) {
    this.#held = held;
  }

  send(bytes: Uint8Array): void {
    const route = this.route;
    if (typeof route !== "function") return this.#held.add(bytes);
    const text = this.#decoder.decode(bytes, { stream: true });
    if (!text.includes("\n")) return this.#keep(text);
    const rows = (this.#takePartial() + text).split("\n");
    this.#keep(rows.pop() ?? "");
    const plain = rows.map(plainRow);
    // Sent before this returns: the process may exit right after the write.
    const sent: SentRows = { text: `${plain.join("\r\n")}\r\n`, written: false };
    this.#unsettled.add(sent);
    this.#routed = new Promise<void>((resolve) => {
      resolve(route(plain, sent));
    }).then(
      () => void this.#unsettled.delete(sent),
      () => {
        if (this.#unsettled.delete(sent)) this.#held.add(encode(sent.text));
      },
    );
  }

  /** Hold what is written from now on; resolves once the rows already sent have settled. */
  end(): Promise<void> {
    if (this.#partialLength > 0) this.send(encode("\n"));
    this.route = "ended";
    return this.#routed;
  }

  /** Every row sent so far has reached the screen. */
  written(): void {
    for (const rows of this.#unsettled) rows.written = true;
  }

  /**
   * The terminal was given back and the process ends: the rows that are not on it are printed. Those
   * of a write that was cut short are printed whole.
   */
  printUnsettled(write: (bytes: Uint8Array) => void): void {
    for (const rows of this.#unsettled) {
      if (!rows.written && rows.onTerminal?.() !== true) write(encode(rows.text));
    }
    this.#unsettled.clear();
  }

  /** The unfinished line as a row, which is then forgotten. */
  takePartialRow(): string {
    return plainRow(this.#takePartial());
  }

  #takePartial(): string {
    const partial = this.#partial.join("");
    this.#partial = [];
    this.#partialLength = 0;
    return partial;
  }

  /**
   * A carriage return rewrites the line, and only what follows the last one is printed; one that
   * ends the text still leaves the line before it to print. So a progress line stays one long, and
   * an endless line keeps its newest `MAX_HELD_BYTES`.
   */
  #keep(text: string): void {
    if (text === "") return;
    const last = text.length > 1 ? text.lastIndexOf("\r", text.length - 2) : -1;
    if (last !== -1 || this.#partial.at(-1)?.endsWith("\r") === true) this.#takePartial();
    const kept = text.slice(Math.max(last + 1, text.length - MAX_HELD_BYTES));
    this.#partial.push(kept);
    this.#partialLength += kept.length;
    while (this.#partialLength > MAX_HELD_BYTES) {
      const oldest = this.#partial[0] ?? "";
      const excess = this.#partialLength - MAX_HELD_BYTES;
      if (oldest.length > excess) this.#partial[0] = oldest.slice(excess);
      else this.#partial.shift();
      this.#partialLength -= Math.min(excess, oldest.length);
    }
  }
}
