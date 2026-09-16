import type { TerminalScreenGeometry, TerminalScreenOptions } from "./screen.ts";

type OutputWrite = (bytes: Uint8Array) => boolean;
type CapturedWrite = (...arguments_: unknown[]) => boolean;
const MAX_CAPTURED_OUTPUT_BYTES = 4_194_304;

/** Captures external writes without intercepting the session's own frames. */
export class CapturedOutput {
  readonly #isOpen: () => boolean;
  readonly #writeOutput: OutputWrite;
  readonly #geometry: () => TerminalScreenGeometry;
  readonly #screen: TerminalScreenOptions;
  readonly #write: CapturedWrite;
  readonly #chunks: Uint8Array[] = [];
  #bytes = 0;
  #descriptor: PropertyDescriptor | undefined;
  #patched = false;

  constructor(
    isOpen: () => boolean,
    writeOutput: OutputWrite,
    geometry: () => TerminalScreenGeometry,
    screen: TerminalScreenOptions,
  ) {
    this.#isOpen = isOpen;
    this.#writeOutput = writeOutput;
    this.#geometry = geometry;
    this.#screen = screen;
    this.#write = (...arguments_: unknown[]): boolean => {
      const encoding = typeof arguments_[1] === "string" ? arguments_[1] : undefined;
      const callback = callbackValue(arguments_[1], arguments_[2]);
      if (!this.#isOpen()) {
        const chunk = arguments_[0];
        return chunk === undefined ? true : this.#writeOutput(toCapturedBytes(chunk, encoding));
      }
      const chunk = arguments_[0];
      if (chunk === undefined) return true;
      const bytes = toCapturedBytes(chunk, encoding);
      if (bytes.byteLength > MAX_CAPTURED_OUTPUT_BYTES - this.#bytes) {
        throw new RangeError("stdio captured output exceeds its byte limit");
      }
      this.#chunks.push(bytes);
      this.#bytes += bytes.byteLength;
      if (callback !== undefined) queueMicrotask(callback);
      return true;
    };
  }

  get write(): CapturedWrite {
    return this.#write;
  }

  patch(output: object): void {
    if (this.#patched || this.#screen.externalOutputMode !== "capture-stdout") return;
    const descriptor = Object.getOwnPropertyDescriptor(output, "write");
    if (
      descriptor !== undefined &&
      descriptor.configurable === false &&
      descriptor.writable !== true
    ) {
      throw new Error("stdio output write cannot be captured");
    }
    this.#descriptor = descriptor;
    if (descriptor?.configurable === false) {
      Object.defineProperty(output, "write", { value: this.#write });
    } else {
      Object.defineProperty(output, "write", {
        configurable: descriptor?.configurable ?? true,
        enumerable: descriptor?.enumerable ?? true,
        value: this.#write,
        writable: descriptor?.writable ?? true,
      });
    }
    this.#patched = true;
  }

  flush(): void {
    if (this.#chunks.length === 0) return;
    this.#writeOutput(capturedEnvelope(concatBytes(this.#chunks), this.#geometry(), this.#screen));
    this.#chunks.length = 0;
    this.#bytes = 0;
  }

  restore(output: object): void {
    if (!this.#patched) return;
    if (this.#descriptor === undefined) {
      if (!Reflect.deleteProperty(output, "write")) {
        throw new Error("stdio output write could not be restored");
      }
    } else {
      Object.defineProperty(output, "write", this.#descriptor);
    }
    this.#descriptor = undefined;
    this.#patched = false;
  }

  clear(): void {
    this.#chunks.length = 0;
    this.#bytes = 0;
  }
}

function callbackValue(first: unknown, second: unknown): (() => void) | undefined {
  if (typeof first === "function") {
    return () => {
      Reflect.apply(first, undefined, []);
    };
  }
  if (typeof second === "function") {
    return () => {
      Reflect.apply(second, undefined, []);
    };
  }
  return undefined;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function toCapturedBytes(value: unknown, encoding: unknown): Uint8Array {
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value !== "string") throw new TypeError("stdio captured output must be bytes or text");
  if (encoding === undefined || encoding === "utf8" || encoding === "utf-8") {
    return new TextEncoder().encode(value);
  }
  if (encoding === "base64" || encoding === "hex") {
    const decoded = globalThis.Buffer?.from(value, encoding);
    if (decoded !== undefined) return Uint8Array.from(decoded);
  }
  throw new TypeError("stdio captured output encoding is unsupported");
}

function capturedEnvelope(
  bytes: Uint8Array,
  geometry: TerminalScreenGeometry,
  screen: TerminalScreenOptions,
): Uint8Array {
  const { renderOffset, terminalHeight } = geometry;
  if (screen.screenMode !== "split-footer" || renderOffset === 0) return bytes;
  const footerTop = renderOffset + 1;
  const prefix = new TextEncoder().encode(`\u001b[1;${renderOffset}r\u001b[1;1H`);
  const suffix = new TextEncoder().encode(`\u001b[r\u001b[${footerTop};${terminalHeight}r\u001b[H`);
  return concatBytes([prefix, bytes, suffix]);
}

export function screenFrameEnvelope(
  bytes: Uint8Array,
  geometry: TerminalScreenGeometry,
  screen: TerminalScreenOptions,
): Uint8Array {
  const { renderOffset, terminalHeight } = geometry;
  if (screen.screenMode !== "split-footer" || renderOffset === 0) return bytes;
  const footerTop = renderOffset + 1;
  return concatBytes([
    new TextEncoder().encode(`\u001b[${footerTop};${terminalHeight}r\u001b[?6h\u001b[H`),
    bytes,
    new TextEncoder().encode("\u001b[?6l\u001b[r"),
  ]);
}
