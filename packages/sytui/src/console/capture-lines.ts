import { StringDecoder } from "node:string_decoder";
import { LONGEST_READ, REDACTED, plainText, withoutMasked } from "./log-text.ts";
import { CONSOLE_LIMITS } from "./schema.ts";

const KEY_MARK = /-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/gu;
/** Longer than any mark of a key. */
const MARK_LENGTH = 100;
/** The lines of the longest keys in use, RSA with 16,384 bits; without an end, text goes on after. */
const KEY_LINES = 200;

/** The text of one `write` call; bytes go through `decoder`, which keeps half a character. */
function textOf(call: readonly unknown[], decoder: StringDecoder): string {
  const [chunk, encoding] = call;
  if (chunk instanceof Uint8Array) {
    return decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }
  if (typeof chunk !== "string") return "";
  const before = decoder.end();
  if (typeof encoding !== "string" || !Buffer.isEncoding(encoding)) return before + chunk;
  return /^utf-?8$/iu.test(encoding)
    ? before + chunk
    : before + decoder.write(Buffer.from(chunk, encoding));
}

/** Cuts what is written to one stream into lines. */
export class WrittenLines {
  readonly #decoder = new StringDecoder("utf8");
  readonly #skipped: () => void;
  #partial = "";
  /** The end of the line so far, which can hold half a mark. */
  #tail = "";
  /** How many more lines are taken for a part of a key; 0 outside one. */
  #keyLines = 0;
  /** Nothing of the line is told, as of one that began inside a key. */
  #secret = false;

  constructor(skipped: () => void) {
    this.#skipped = skipped;
  }

  /** The text of a call, without cutting it into lines. */
  decode(call: readonly unknown[]): string {
    return textOf(call, this.#decoder);
  }

  /** The lines this call ended. */
  write(call: readonly unknown[]): string[] {
    const text = textOf(call, this.#decoder);
    const lines: string[] = [];
    let from = this.#firstKept(text);
    for (let end = text.indexOf("\n", from); end >= 0; end = text.indexOf("\n", from)) {
      this.#append(text, from, end);
      lines.push(this.#finish());
      from = end + 1;
    }
    this.#append(text, from, text.length);
    return lines;
  }

  /** The last line, when nothing ended it. */
  end(): string[] {
    this.#partial += this.#decoder.end();
    return this.#partial === "" ? [] : [this.#finish()];
  }

  /**
   * Takes what masked fields hold out of the line that nothing ended yet: it can wait longer than
   * they hold it. `masked` is asked only where there is such a line, and null hides all of it.
   */
  hide(masked: () => readonly string[] | null): void {
    if (this.#partial === "" || this.#secret) return;
    const values = masked();
    if (values?.length === 0) return;
    if (values !== null) {
      const kept = withoutMasked(this.#partial, values);
      const plain = plainText(kept);
      // A full line must not become shorter: what was cut off after it would no longer count.
      const fits = kept === this.#partial || this.#partial.length <= LONGEST_READ;
      // Control codes can stand inside a value.
      if (fits && withoutMasked(plain, values) === plain) {
        this.#partial = kept;
        return;
      }
    }
    this.#partial = REDACTED;
    this.#secret = true;
  }

  /** Where the lines begin that the log has room for: one write can hold millions. */
  #firstKept(text: string): number {
    let at = text.length;
    for (let lines = 0; lines <= CONSOLE_LIMITS.records; lines += 1) {
      if (at === 0) return 0;
      at = text.lastIndexOf("\n", at - 1);
      if (at < 0) return 0;
    }
    this.#partial = "";
    this.#tail = "";
    this.#keyLines = 0;
    // Whether the lines left out end inside a key is not worth reading them all.
    this.#readMarks(text.slice(Math.max(0, at - LONGEST_READ), at));
    this.#endKeyLine();
    this.#skipped();
    return at + 1;
  }

  /** Keeps one character more than is read, so that the log sees the line was longer. */
  #append(text: string, from: number, to: number): void {
    const part = text.slice(from, to);
    const room = LONGEST_READ + 1 - this.#partial.length;
    if (room > 0) this.#partial += part.slice(0, room);
    this.#readMarks(part);
  }

  /** The last mark counts, wherever it is in the line and however many calls wrote it. */
  #readMarks(part: string): void {
    const text = this.#tail + part;
    for (const [, mark] of text.matchAll(KEY_MARK)) this.#keyLines = mark === "END" ? 0 : KEY_LINES;
    this.#tail = text.slice(-MARK_LENGTH);
  }

  #endKeyLine(): void {
    this.#tail = "";
    if (this.#secret && this.#keyLines > 0) this.#keyLines -= 1;
    this.#secret = this.#keyLines > 0;
  }

  #finish(): string {
    const line = this.#partial.endsWith("\r") ? this.#partial.slice(0, -1) : this.#partial;
    this.#partial = "";
    // A key is a secret as a whole, and only its first line says so.
    const secret = this.#secret;
    this.#endKeyLine();
    // A progress line rewrites itself with carriage returns; its last state is what shows.
    return secret ? REDACTED : line.slice(line.lastIndexOf("\r") + 1);
  }
}
