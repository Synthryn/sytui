const ANSI_SEQUENCE_LIMIT = 4_096;
const MAX_TRANSFORMED_BYTES = 4_194_304;
const ESC = 0x1b;
const CSI = 0x9b;
const ST = 0x9c;
const UTF8_REPLACEMENT = Object.freeze([0xef, 0xbf, 0xbd]);

type ParserState = "csi" | "escape" | "ground" | "string" | "string-escape";

/** Incrementally admits only controls that cannot escape the active scroll region. */
export class RegionSafeOutput {
  readonly #sequence: number[] = [];
  readonly #utf8: number[] = [];
  // The rejected lead is already replaced; this only shields its bounded tail from C1 parsing.
  #malformedUtf8TailBytes = 0;
  #expectedUtf8Bytes = 0;
  #state: ParserState = "ground";
  #stringBytes = 0;

  get settled(): boolean {
    return this.#state === "ground" && this.#utf8.length === 0;
  }

  transform(bytes: Uint8Array, renderHeight: number | null, maxBytes: number): Uint8Array {
    const output: number[] = [];
    const append = (values: readonly number[]): void => {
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

  #consume(
    byte: number,
    renderHeight: number | null,
    append: (values: readonly number[]) => void,
  ): void {
    if (this.#state === "ground" && this.#consumeMalformedUtf8Tail(byte)) return;
    if (this.#state === "ground" && this.#consumeUtf8(byte, append)) return;
    switch (this.#state) {
      case "ground":
        this.#consumeGround(byte, append);
        return;
      case "escape":
        this.#consumeEscape(byte);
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

  #consumeUtf8(byte: number, append: (values: readonly number[]) => void): boolean {
    if (this.#utf8.length > 0) {
      if (byte >= 0x80 && byte <= 0xbf) {
        this.#utf8.push(byte);
        if (this.#utf8.length === this.#expectedUtf8Bytes) {
          if (!isValidUtf8Sequence(this.#utf8)) append(UTF8_REPLACEMENT);
          else if (!(this.#utf8[0] === 0xc2 && byte <= 0x9f)) append(this.#utf8);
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
        this.#malformedUtf8TailBytes = rejectedUtf8TailLength(byte);
        return true;
      }
      return false;
    }
    this.#utf8.push(byte);
    this.#expectedUtf8Bytes = expected;
    return true;
  }

  #consumeMalformedUtf8Tail(byte: number): boolean {
    if (this.#malformedUtf8TailBytes === 0) return false;
    if (byte >= 0x80 && byte <= 0xbf) {
      this.#malformedUtf8TailBytes -= 1;
      return true;
    }
    this.#malformedUtf8TailBytes = 0;
    return false;
  }

  #consumeGround(byte: number, append: (values: readonly number[]) => void): void {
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
      this.#stringBytes = 1;
      return;
    }
    if (byte === ST || (byte >= 0x80 && byte <= 0x9f) || byte === 0x7f) return;
    if (byte >= 0x20 || byte === 0x08 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      append([byte]);
    }
  }

  #consumeEscape(byte: number): void {
    this.#sequence.push(byte);
    this.#assertSequenceBound();
    if (byte === 0x5b) {
      this.#state = "csi";
      return;
    }
    if (byte === 0x5d || byte === 0x50 || byte === 0x58 || byte === 0x5e || byte === 0x5f) {
      this.#sequence.length = 0;
      this.#state = "string";
      this.#stringBytes = 2;
      return;
    }
    if (byte === ESC) {
      this.#sequence.splice(0, this.#sequence.length - 1);
      return;
    }
    if (byte >= 0x30 && byte <= 0x7e) this.#finishControl();
  }

  #consumeCsi(
    byte: number,
    renderHeight: number | null,
    append: (values: readonly number[]) => void,
  ): void {
    this.#sequence.push(byte);
    this.#assertSequenceBound();
    if (byte < 0x40 || byte > 0x7e) return;
    let safe: readonly number[];
    try {
      safe = safeCsi(this.#sequence, renderHeight);
    } finally {
      this.#finishControl();
    }
    if (safe.length > 0) append(safe);
  }

  #consumeString(byte: number): void {
    this.#stringBytes += 1;
    this.#assertStringBound();
    if (byte === 0x07 || byte === ST) {
      this.#finishControl();
      return;
    }
    if (byte === ESC) this.#state = "string-escape";
  }

  #consumeStringEscape(byte: number): void {
    this.#stringBytes += 1;
    this.#assertStringBound();
    if (byte === 0x5c || byte === 0x07 || byte === ST) {
      this.#finishControl();
      return;
    }
    this.#state = byte === ESC ? "string-escape" : "string";
  }

  #assertSequenceBound(): void {
    if (this.#sequence.length <= ANSI_SEQUENCE_LIMIT) return;
    this.#reset();
    throw new RangeError("stdio ANSI control sequence exceeds its byte limit");
  }

  #assertStringBound(): void {
    if (this.#stringBytes <= ANSI_SEQUENCE_LIMIT) return;
    this.#reset();
    throw new RangeError("stdio ANSI string control exceeds its byte limit");
  }

  #finishControl(): void {
    this.#sequence.length = 0;
    this.#state = "ground";
    this.#stringBytes = 0;
  }

  #reset(): void {
    this.#finishControl();
    this.#utf8.length = 0;
    this.#malformedUtf8TailBytes = 0;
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
  if (final === 0x4a) {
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
  if (body.length > 1 || (body.length === 1 && (body[0] < 0x30 || body[0] > 0x33))) return [];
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

function rejectedUtf8TailLength(byte: number): number {
  if (byte === 0xc0 || byte === 0xc1) return 1;
  if (byte >= 0xf5) return 3;
  return 0;
}
