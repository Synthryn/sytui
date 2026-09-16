import type { TerminalScreenGeometry, TerminalScreenOptions } from "./screen.ts";

type OutputWrite = (bytes: Uint8Array) => boolean;
type CapturedWrite = (...arguments_: unknown[]) => boolean;
const MAX_CAPTURED_OUTPUT_BYTES = 4_194_304;

interface OutputEvents {
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
}

interface CapturedChunk {
  readonly bytes: Uint8Array;
  readonly callback: (() => void) | undefined;
}

interface CaptureLease {
  readonly owner: symbol;
  readonly descriptor: PropertyDescriptor | undefined;
  readonly originalWriter: OutputWrite;
}

const CAPTURE_LEASES = new WeakMap<object, CaptureLease>();
type OutputWriteMethod = (...arguments_: unknown[]) => unknown;

export function createOutputWriter(output: object): OutputWrite {
  const lease = CAPTURE_LEASES.get(output);
  if (lease !== undefined) return lease.originalWriter;
  const value = Reflect.get(output, "write") as unknown;
  if (!isOutputWriteMethod(value)) throw new TypeError("stdio output must be writable");
  return (bytes: Uint8Array): boolean => {
    const result = Reflect.apply(value, output, [bytes]);
    if (typeof result !== "boolean") {
      throw new TypeError("stdio output write must return boolean");
    }
    return result;
  };
}

/** Captures external writes without intercepting the session's own frames. */
export class CapturedOutput {
  readonly #isOpen: () => boolean;
  readonly #writeOutput: OutputWrite;
  readonly #output: OutputEvents;
  readonly #geometry: () => TerminalScreenGeometry;
  readonly #screen: TerminalScreenOptions;
  readonly #write: CapturedWrite;
  readonly #chunks: CapturedChunk[] = [];
  readonly #pendingCallbacks: (() => void)[] = [];
  readonly #owner = Symbol("stdio-output-capture");
  #bytes = 0;
  #descriptor: PropertyDescriptor | undefined;
  #patched = false;
  #waitingForDrain = false;
  #restoreAfterSettle: object | null = null;
  #restoreError: unknown = null;

  constructor(
    isOpen: () => boolean,
    writeOutput: OutputWrite,
    geometry: () => TerminalScreenGeometry,
    screen: TerminalScreenOptions,
    output: OutputEvents,
  ) {
    this.#isOpen = isOpen;
    this.#writeOutput = writeOutput;
    this.#geometry = geometry;
    this.#screen = screen;
    this.#output = output;
    this.#write = (...arguments_: unknown[]): boolean => {
      const encoding = typeof arguments_[1] === "string" ? arguments_[1] : undefined;
      const callback = callbackValue(arguments_[1], arguments_[2]);
      if (!this.#isOpen()) {
        const chunk = arguments_[0];
        if (chunk === undefined) {
          settleCallback(callback);
          return true;
        }
        const accepted = this.#writeOutput(toCapturedBytes(chunk, encoding));
        settleCallback(callback);
        return accepted;
      }
      const chunk = arguments_[0];
      if (chunk === undefined) {
        settleCallback(callback);
        return true;
      }
      const bytes = toCapturedBytes(chunk, encoding);
      if (bytes.byteLength > MAX_CAPTURED_OUTPUT_BYTES - this.#bytes) {
        throw new RangeError("stdio captured output exceeds its byte limit");
      }
      this.#chunks.push({ bytes, callback });
      this.#bytes += bytes.byteLength;
      return !this.#waitingForDrain;
    };
  }

  get write(): CapturedWrite {
    return this.#write;
  }

  patch(output: object): void {
    if (this.#patched || this.#screen.externalOutputMode !== "capture-stdout") return;
    const descriptor = Object.getOwnPropertyDescriptor(output, "write");
    const currentLease = CAPTURE_LEASES.get(output);
    if (currentLease !== undefined && currentLease.owner !== this.#owner) {
      throw new Error("stdio output is already owned by another capture session");
    }
    if (
      descriptor !== undefined &&
      descriptor.configurable === false &&
      descriptor.writable !== true
    ) {
      throw new Error("stdio output write cannot be captured");
    }
    this.#descriptor = descriptor;
    try {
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
    } catch (cause: unknown) {
      this.#descriptor = undefined;
      throw cause;
    }
    CAPTURE_LEASES.set(output, {
      owner: this.#owner,
      descriptor,
      originalWriter: this.#writeOutput,
    });
    this.#patched = true;
  }

  get pending(): boolean {
    return this.#waitingForDrain;
  }

  get restoreError(): unknown {
    return this.#restoreError;
  }

  flush(): void {
    if (this.#waitingForDrain || this.#chunks.length === 0) return;
    const chunks = this.#chunks.splice(0);
    const callbacks = chunks.flatMap(({ callback }) => (callback === undefined ? [] : [callback]));
    const bytes = concatBytes(chunks.map(({ bytes: chunk }) => chunk));
    this.#bytes = 0;
    this.#pendingCallbacks.push(...callbacks);
    this.#waitingForDrain = true;
    this.#output.on("drain", this.#onDrain);
    this.#output.on("error", this.#onError);
    this.#output.on("close", this.#onClose);
    let accepted: boolean;
    try {
      accepted = this.#writeOutput(capturedEnvelope(bytes, this.#geometry(), this.#screen));
    } catch (cause: unknown) {
      this.#settlePending();
      throw cause;
    }
    if (accepted) {
      this.#settlePending();
      return;
    }
  }

  restore(output: object): void {
    if (!this.#patched) return;
    const lease = CAPTURE_LEASES.get(output);
    if (lease === undefined || lease.owner !== this.#owner) {
      throw new Error("stdio output capture lease is stale");
    }
    if (Reflect.get(output, "write") !== this.#write) {
      CAPTURE_LEASES.delete(output);
      this.#descriptor = undefined;
      this.#patched = false;
      throw new Error("stdio output write was replaced while captured");
    }
    if (this.#descriptor === undefined) {
      if (!Reflect.deleteProperty(output, "write")) {
        throw new Error("stdio output write could not be restored");
      }
    } else {
      Object.defineProperty(output, "write", this.#descriptor);
    }
    CAPTURE_LEASES.delete(output);
    this.#descriptor = undefined;
    this.#patched = false;
    this.#restoreError = null;
  }

  restoreWhenSettled(output: object): void {
    if (!this.#waitingForDrain) {
      this.restore(output);
      return;
    }
    this.#restoreAfterSettle = output;
  }

  clear(): void {
    this.#chunks.length = 0;
    this.#bytes = 0;
  }

  readonly #onDrain = (): void => {
    this.#settlePending();
  };

  readonly #onError = (): void => {
    this.#settlePending();
  };

  readonly #onClose = (): void => {
    this.#settlePending();
  };

  #settlePending(): void {
    if (!this.#waitingForDrain) return;
    this.#output.removeListener("drain", this.#onDrain);
    this.#output.removeListener("error", this.#onError);
    this.#output.removeListener("close", this.#onClose);
    this.#waitingForDrain = false;
    this.#settleCallbacks(this.#pendingCallbacks.splice(0));
    const output = this.#restoreAfterSettle;
    this.#restoreAfterSettle = null;
    if (output !== null) {
      try {
        this.restore(output);
      } catch (cause: unknown) {
        this.#restoreError = cause;
      }
    }
  }

  #settleCallbacks(callbacks: readonly (() => void)[]): void {
    for (const callback of callbacks) queueMicrotask(callback);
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

function isOutputWriteMethod(value: unknown): value is OutputWriteMethod {
  return typeof value === "function";
}

function settleCallback(callback: (() => void) | undefined): void {
  if (callback !== undefined) queueMicrotask(callback);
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
  const prefix = new TextEncoder().encode(`\u001b[1;${renderOffset}r\u001b[?6h\u001b[H`);
  const suffix = new TextEncoder().encode(
    `\u001b[?6l\u001b[r\u001b[${footerTop};${terminalHeight}r\u001b[H`,
  );
  return concatBytes([prefix, regionSafeBytes(bytes, renderOffset), suffix]);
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
    regionSafeBytes(bytes, geometry.renderHeight),
    new TextEncoder().encode("\u001b[?6l\u001b[r"),
  ]);
}

function regionSafeBytes(bytes: Uint8Array, renderHeight: number): Uint8Array {
  const clear = regionClearSequence(renderHeight);
  const replacements: Uint8Array[] = [];
  let start = 0;
  for (let index = 0; index + 3 < bytes.byteLength; index += 1) {
    if (
      bytes[index] !== 0x1b ||
      bytes[index + 1] !== 0x5b ||
      (bytes[index + 2] !== 0x32 && bytes[index + 2] !== 0x33) ||
      bytes[index + 3] !== 0x4a
    ) {
      continue;
    }
    replacements.push(bytes.slice(start, index), clear);
    index += 3;
    start = index + 1;
  }
  if (replacements.length === 0) return bytes;
  replacements.push(bytes.slice(start));
  return concatBytes(replacements);
}

function regionClearSequence(renderHeight: number): Uint8Array {
  let sequence = "\u001b[H\u001b[2K";
  for (let row = 1; row < renderHeight; row += 1) {
    sequence += "\u001b[1B\u001b[2K";
  }
  return new TextEncoder().encode(`${sequence}\u001b[H`);
}
