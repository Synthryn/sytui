const ANSI_SEQUENCE_LIMIT = 4_096;
const MAX_TRANSFORMED_BYTES = 4_194_304;
const ESC = 0x1b;
const CSI = 0x9b;
const ST = 0x9c;
const LINE_FEED = 0x0a;
const ERASE_DISPLAY = 0x4a;
const UTF8_REPLACEMENT = Object.freeze([0xef, 0xbf, 0xbd]);

type Append = (values: readonly number[], erase?: boolean) => void;
type ParserState = "csi" | "escape" | "ground" | "string" | "string-escape";

/**
 * Incrementally admits only controls that cannot escape the active scroll region. What an app
 * writes never makes it throw: a sequence past its limit is dropped, and a newline ends any
 * sequence or string still open, so a stray opener costs at most the rest of its line.
 */
export class RegionSafeOutput {
  readonly #sequence: number[] = [];
  readonly #utf8: number[] = [];
  // Rejected bytes are replaced immediately; this shields their continuation run from C1 parsing.
  #malformedUtf8Run = false;
  #expectedUtf8Bytes = 0;
  #state: ParserState = "ground";
  // Inside a string: the continuation bytes its current character still has, which are no controls.
  #stringContinuations = 0;
  #stringLead = 0;

  get settled(): boolean {
    return this.#state === "ground" && this.#utf8.length === 0;
  }

  transform(bytes: Uint8Array, renderHeight: number | null, maxBytes: number): Uint8Array {
    const output: number[] = [];
    let erased = false;
    const append = (values: readonly number[], erase = false): void => {
      // Erasing an erased region again changes nothing, and each erase is spelled row by row.
      if (erase && erased) return;
      erased = erase;
      if (values.length > maxBytes - output.length) {
        this.#reset();
        throw new RangeError("stdio captured output exceeds its post-transform byte limit");
      }
      output.push(...values);
    };
    for (const byte of bytes) this.#consume(byte, renderHeight, append);
    return Uint8Array.from(output);
  }

  finish(maxBytes: number): Uint8Array {
    const output: number[] = [];
    if (this.#utf8.length > 0) {
      if (UTF8_REPLACEMENT.length > maxBytes) {
        this.#reset();
        throw new RangeError("stdio captured output exceeds its post-transform byte limit");
      }
      output.push(...UTF8_REPLACEMENT);
    }
    this.#reset();
    return Uint8Array.from(output);
  }

  discard(): void {
    this.#reset();
  }

  #consume(byte: number, renderHeight: number | null, append: Append): void {
    if (this.#state === "ground" && this.#consumeMalformedUtf8Run(byte)) return;
    if (this.#state === "ground" && this.#consumeUtf8(byte, append)) return;
    if (byte === LINE_FEED) this.#finishControl();
    switch (this.#state) {
      case "ground":
        this.#consumeGround(byte, append);
        return;
      case "escape":
        this.#consumeEscape(byte, append);
        return;
      case "csi":
        this.#consumeCsi(byte, renderHeight, append);
        return;
      case "string":
        this.#consumeString(byte);
        return;
      case "string-escape":
        this.#consumeStringEscape(byte);
    }
  }

  #consumeUtf8(byte: number, append: Append): boolean {
    if (this.#utf8.length > 0) {
      if (byte >= 0x80 && byte <= 0xbf) {
        this.#utf8.push(byte);
        if (this.#utf8.length === this.#expectedUtf8Bytes) {
          if (!isValidUtf8Sequence(this.#utf8)) {
            append(UTF8_REPLACEMENT);
            this.#malformedUtf8Run = true;
          } else if (this.#utf8[0] === 0xc2 && byte <= 0x9f) {
            // A C1 control written as text is the same control as its one byte.
            this.#consumeGround(byte, append);
          } else append(this.#utf8);
          this.#utf8.length = 0;
          this.#expectedUtf8Bytes = 0;
        }
        return true;
      }
      append(UTF8_REPLACEMENT);
      this.#utf8.length = 0;
      this.#expectedUtf8Bytes = 0;
    }
    const expected = utf8SequenceLength(byte);
    if (expected === 0) {
      if (byte >= 0xa0) {
        append(UTF8_REPLACEMENT);
        this.#malformedUtf8Run = true;
        return true;
      }
      return false;
    }
    this.#utf8.push(byte);
    this.#expectedUtf8Bytes = expected;
    return true;
  }

  #consumeMalformedUtf8Run(byte: number): boolean {
    if (!this.#malformedUtf8Run) return false;
    if (byte >= 0x80 && byte <= 0xbf) {
      return true;
    }
    this.#malformedUtf8Run = false;
    return false;
  }

  #consumeGround(byte: number, append: Append): void {
    if (byte === ESC) {
      this.#state = "escape";
      this.#sequence.push(byte);
      return;
    }
    if (byte === CSI) {
      this.#state = "csi";
      this.#sequence.push(byte);
      return;
    }
    if (isC1StringStart(byte)) {
      this.#state = "string";
      return;
    }
    if (byte === ST || (byte >= 0x80 && byte <= 0x9f) || byte === 0x7f) return;
    if (byte >= 0x20 || byte === 0x08 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      append([byte]);
    }
  }

  #consumeEscape(byte: number, append: Append): void {
    if (byte >= 0x80) {
      // No escape sequence holds such a byte; it is read as the text or control it is.
      this.#finishControl();
      this.#consume(byte, null, append);
      return;
    }
    this.#keep(byte);
    if (byte === 0x5b) {
      this.#state = "csi";
      return;
    }
    if (byte === 0x5d || byte === 0x50 || byte === 0x58 || byte === 0x5e || byte === 0x5f) {
      this.#sequence.length = 0;
      this.#state = "string";
      return;
    }
    if (byte === ESC) {
      this.#sequence.splice(0, this.#sequence.length - 1);
      return;
    }
    if (byte >= 0x30 && byte <= 0x7e) this.#finishControl();
  }

  #consumeCsi(byte: number, renderHeight: number | null, append: Append): void {
    this.#keep(byte);
    if (byte < 0x40 || byte > 0x7e) return;
    let safe: readonly number[] = [];
    try {
      if (this.#sequence.length <= ANSI_SEQUENCE_LIMIT) {
        safe = safeCsi(this.#sequence, renderHeight);
      }
    } finally {
      this.#finishControl();
    }
    if (safe.length > 0) append(safe, renderHeight !== null && byte === ERASE_DISPLAY);
  }

  /** Holds the sequence up to one byte past its limit, which marks it as one to drop. */
  #keep(byte: number): void {
    if (this.#sequence.length <= ANSI_SEQUENCE_LIMIT) this.#sequence.push(byte);
  }

  /** Nothing of a string is kept, so it may be any length. */
  #consumeString(byte: number): void {
    if (this.#stringContinuations > 0 && byte >= 0x80 && byte <= 0xbf) {
      this.#stringContinuations -= 1;
      // The terminator written as text ends the string like its one byte.
      if (this.#stringLead === 0xc2 && byte === ST) this.#finishControl();
      return;
    }
    this.#stringContinuations = Math.max(0, utf8SequenceLength(byte) - 1);
    this.#stringLead = byte;
    if (byte === 0x07 || byte === ST) {
      this.#finishControl();
      return;
    }
    if (byte === ESC) this.#state = "string-escape";
  }

  #consumeStringEscape(byte: number): void {
    if (byte === 0x5c) {
      this.#finishControl();
      return;
    }
    this.#state = "string";
    this.#consumeString(byte);
  }

  #finishControl(): void {
    this.#sequence.length = 0;
    this.#state = "ground";
    this.#stringContinuations = 0;
  }

  #reset(): void {
    this.#finishControl();
    this.#utf8.length = 0;
    this.#malformedUtf8Run = false;
    this.#expectedUtf8Bytes = 0;
  }
}

function safeCsi(sequence: readonly number[], renderHeight: number | null): readonly number[] {
  const bodyStart = sequence[0] === ESC ? 2 : 1;
  const final = sequence.at(-1);
  if (final === undefined) return [];
  const body = sequence.slice(bodyStart, -1);
  if (body.some((byte) => byte < 0x20 || byte > 0x3f)) return [];
  const hasIntermediate = body.some((byte) => byte >= 0x20 && byte <= 0x2f);
  const hasPrivateParameter = body.some((byte) => byte >= 0x3c && byte <= 0x3f);
  if (hasIntermediate || hasPrivateParameter) return [];
  if (final === ERASE_DISPLAY) {
    if (renderHeight === null) return [ESC, 0x5b, ...body, final];
    return safeEraseDisplay(body, renderHeight);
  }
  if (!SAFE_CSI_FINALS.has(final)) return [];
  return [ESC, 0x5b, ...body, final];
}

const SAFE_CSI_FINALS = new Set([
  0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x4b, 0x4c, 0x4d, 0x50, 0x53, 0x58, 0x64,
  0x66, 0x6d,
]);

function safeEraseDisplay(body: readonly number[], renderHeight: number): readonly number[] {
  const [first] = body;
  if (body.length > 1 || (first !== undefined && (first < 0x30 || first > 0x33))) return [];
  const length = 8 * renderHeight + 2;
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_TRANSFORMED_BYTES) {
    throw new RangeError("stdio render region is too large to clear safely");
  }
  const output: number[] = [ESC, 0x5b, 0x48, ESC, 0x5b, 0x32, 0x4b];
  for (let row = 1; row < renderHeight; row += 1) {
    output.push(ESC, 0x5b, 0x31, 0x42, ESC, 0x5b, 0x32, 0x4b);
  }
  output.push(ESC, 0x5b, 0x48);
  return output;
}

function isC1StringStart(byte: number): boolean {
  return byte === 0x90 || byte === 0x98 || byte === 0x9d || byte === 0x9e || byte === 0x9f;
}

function utf8SequenceLength(byte: number): number {
  if (byte >= 0xc2 && byte <= 0xdf) return 2;
  if (byte >= 0xe0 && byte <= 0xef) return 3;
  if (byte >= 0xf0 && byte <= 0xf4) return 4;
  return 0;
}

function isValidUtf8Sequence(bytes: readonly number[]): boolean {
  const lead = bytes[0];
  const second = bytes[1];
  if (lead === undefined || second === undefined) return false;
  return (
    (lead !== 0xe0 || second >= 0xa0) &&
    (lead !== 0xed || second <= 0x9f) &&
    (lead !== 0xf0 || second >= 0x90) &&
    (lead !== 0xf4 || second <= 0x8f)
  );
}
