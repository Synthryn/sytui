import { RegionSafeOutput } from "./region-safe-output.ts";
import type { TerminalScreenGeometry, TerminalScreenOptions } from "./screen.ts";

type OutputWrite = (bytes: Uint8Array) => boolean;
type CapturedWrite = (...arguments_: unknown[]) => boolean;
type WriteCallback = (error?: Error) => void;

const MAX_CAPTURED_OUTPUT_BYTES = 4_194_304;
const MAX_CAPTURED_WRITES = 1_024;

interface OutputEvents {
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
}

interface OutputOperation {
  readonly bytes: Uint8Array;
  readonly callbacks: readonly WriteCallback[];
  readonly capturedBytes: number;
  done: boolean;
  error: Error | undefined;
  resolve: (() => void) | undefined;
  reject: ((error: Error) => void) | undefined;
}

interface CaptureLease {
  readonly owner: symbol;
}

type OutputWriteMethod = (...arguments_: unknown[]) => unknown;
const CAPTURE_LEASES = new WeakMap<object, CaptureLease>();

export function createOutputWriter(output: object): OutputWrite {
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
  readonly #writeOutput: OutputWrite;
  readonly #output: OutputEvents;
  readonly #geometry: () => TerminalScreenGeometry;
  readonly #screen: TerminalScreenOptions;
  readonly #write: CapturedWrite;
  readonly #capturedParser = new RegionSafeOutput();
  readonly #frameParser = new RegionSafeOutput();
  readonly #chunks: Uint8Array[] = [];
  readonly #callbacks: WriteCallback[] = [];
  readonly #deferredCallbacks: WriteCallback[] = [];
  readonly #queue: OutputOperation[] = [];
  readonly #owner = Symbol("stdio-output-capture");
  readonly #observedWriter: unknown;
  readonly #prototypeWriter: unknown;
  #active: OutputOperation | null = null;
  #capturedBytes = 0;
  #capturedWrites = 0;
  #descriptor: PropertyDescriptor | undefined;
  #failure: Error | null = null;
  #patched = false;
  #restoreAfterSettle: object | null = null;
  #restoreError: unknown = null;
  #scheduledCallbacks = 0;
  #waitingForDrain = false;

  constructor(
    _isOpen: () => boolean,
    writeOutput: OutputWrite,
    geometry: () => TerminalScreenGeometry,
    screen: TerminalScreenOptions,
    output: OutputEvents,
  ) {
    this.#writeOutput = writeOutput;
    this.#geometry = geometry;
    this.#screen = screen;
    this.#output = output;
    this.#observedWriter = Reflect.get(output, "write");
    this.#prototypeWriter = inheritedWrite(output);
    this.#write = (...arguments_: unknown[]): boolean => this.#capture(arguments_);
  }

  get write(): CapturedWrite {
    return this.#write;
  }

  get pending(): boolean {
    return (
      this.#active !== null ||
      this.#queue.length > 0 ||
      this.#chunks.length > 0 ||
      this.#callbacks.length > 0 ||
      this.#deferredCallbacks.length > 0 ||
      this.#scheduledCallbacks > 0 ||
      !this.#capturedParser.settled
    );
  }

  get restoreError(): unknown {
    return this.#restoreError ?? this.#failure;
  }

  patch(output: object): void {
    if (this.#patched || this.#screen.externalOutputMode !== "capture-stdout") return;
    const currentLease = CAPTURE_LEASES.get(output);
    if (currentLease !== undefined && currentLease.owner !== this.#owner) {
      throw new Error("stdio output is already owned by another capture session");
    }
    this.#assertWriteProvenance(output);
    const descriptor = Object.getOwnPropertyDescriptor(output, "write");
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
    CAPTURE_LEASES.set(output, { owner: this.#owner });
    this.#patched = true;
  }

  flush(): void {
    const operation = this.#flushCaptured();
    this.#pump();
    if (operation?.error !== undefined) throw operation.error;
  }

  writeFrame(bytes: Uint8Array): boolean | Promise<void> {
    if (this.#screen.screenMode !== "split-footer") return this.#writeOutput(bytes);
    if (this.#failure !== null) throw this.#failure;
    const geometry = this.#geometry();
    const safe = this.#frameParser.transform(
      bytes,
      geometry.renderHeight,
      MAX_CAPTURED_OUTPUT_BYTES,
    );
    const framed = frameEnvelope(safe, geometry, this.#screen);
    if (framed.byteLength > MAX_CAPTURED_OUTPUT_BYTES) {
      throw new RangeError("stdio frame exceeds its post-transform byte limit");
    }
    this.#flushCaptured();
    const operation = createOperation(framed, [], 0);
    this.#queue.push(operation);
    this.#pump();
    return operationResult(operation);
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
    if (!this.#patched) return;
    this.#restoreAfterSettle = output;
    try {
      const tail = this.#capturedParser.finish(MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes);
      this.#appendCaptured(tail);
      this.#releaseDeferredCallbacks();
      this.#flushCaptured();
      this.#frameParser.finish(MAX_CAPTURED_OUTPUT_BYTES);
      this.#pump();
    } catch (cause: unknown) {
      const error = asOutputError(cause, "stdio captured output could not be finalized");
      this.#restoreError = error;
      this.#failAll(error);
    }
    this.#maybeRestore();
  }

  clear(): void {
    if (this.pending) return;
    this.#failure = null;
    this.#restoreError = null;
  }

  readonly #onDrain = (): void => {
    const operation = this.#active;
    if (operation === null || !this.#waitingForDrain) return;
    this.#detachOutputSettlement();
    this.#active = null;
    this.#complete(operation);
    this.#pump();
    this.#maybeRestore();
  };

  readonly #onError = (cause: unknown): void => {
    this.#failAll(asOutputError(cause, "stdio captured output failed"));
  };

  readonly #onClose = (): void => {
    this.#failAll(new Error("stdio output closed before captured output drained"));
  };

  #capture(arguments_: readonly unknown[]): boolean {
    if (this.#failure !== null) throw this.#failure;
    const callback = callbackValue(arguments_[1], arguments_[2]);
    const chunk = arguments_[0];
    if (chunk === undefined) {
      if (callback !== undefined) this.#deferCallback(callback);
    } else {
      const encoding = typeof arguments_[1] === "string" ? arguments_[1] : undefined;
      const bytes = toCapturedBytes(chunk, encoding);
      const geometry = this.#geometry();
      const safe = this.#capturedParser.transform(
        bytes,
        geometry.renderOffset === 0 ? geometry.terminalHeight : geometry.renderOffset,
        MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes,
      );
      this.#appendCaptured(safe);
      if (callback !== undefined) this.#deferCallback(callback);
    }
    if (this.#capturedParser.settled) this.#releaseDeferredCallbacks();
    if (this.#restoreAfterSettle !== null) {
      this.#flushCaptured();
      this.#pump();
    }
    return !this.#waitingForDrain;
  }

  #deferCallback(callback: WriteCallback): void {
    if (this.#capturedWrites >= MAX_CAPTURED_WRITES) {
      throw new RangeError("stdio captured output exceeds its write limit");
    }
    this.#capturedWrites += 1;
    this.#deferredCallbacks.push(callback);
  }

  #releaseDeferredCallbacks(): void {
    this.#callbacks.push(...this.#deferredCallbacks.splice(0));
  }

  #appendCaptured(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    if (bytes.byteLength > MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes) {
      throw new RangeError("stdio captured output exceeds its post-transform byte limit");
    }
    this.#chunks.push(bytes);
    this.#capturedBytes += bytes.byteLength;
  }

  #flushCaptured(): OutputOperation | undefined {
    if (this.#chunks.length === 0 && this.#callbacks.length === 0) return undefined;
    const payload = concatBytes(this.#chunks.splice(0));
    const callbacks = this.#callbacks.splice(0);
    const bytes = capturedEnvelope(payload, this.#geometry(), this.#screen);
    const envelopeBytes = bytes.byteLength - payload.byteLength;
    if (envelopeBytes > MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes) {
      this.#chunks.unshift(payload);
      this.#callbacks.unshift(...callbacks);
      throw new RangeError("stdio captured output exceeds its post-transform byte limit");
    }
    this.#capturedBytes += envelopeBytes;
    const operation = createOperation(bytes, callbacks, bytes.byteLength);
    this.#queue.push(operation);
    return operation;
  }

  #pump(): void {
    while (this.#active === null && this.#queue.length > 0 && this.#failure === null) {
      const operation = this.#queue.shift();
      if (operation === undefined) return;
      this.#active = operation;
      this.#waitingForDrain = true;
      this.#attachOutputSettlement();
      let accepted = false;
      try {
        accepted = this.#writeOutput(operation.bytes);
      } catch (cause: unknown) {
        this.#failAll(asOutputError(cause, "stdio captured output failed"));
      }
      if (operation.done) continue;
      if (!accepted) return;
      this.#detachOutputSettlement();
      this.#active = null;
      this.#complete(operation);
    }
    this.#maybeRestore();
  }

  #complete(operation: OutputOperation): void {
    operation.done = true;
    this.#capturedBytes -= operation.capturedBytes;
    this.#capturedWrites -= operation.callbacks.length;
    operation.resolve?.();
    for (const callback of operation.callbacks) this.#scheduleCallback(callback);
  }

  #failAll(error: Error): void {
    if (this.#failure === null) this.#failure = error;
    this.#detachOutputSettlement();
    const operations =
      this.#active === null ? this.#queue.splice(0) : [this.#active, ...this.#queue.splice(0)];
    this.#active = null;
    for (const operation of operations) {
      operation.done = true;
      operation.error = error;
      operation.reject?.(error);
      for (const callback of operation.callbacks) this.#scheduleCallback(callback, error);
    }
    const callbacks = [...this.#callbacks.splice(0), ...this.#deferredCallbacks.splice(0)];
    for (const callback of callbacks) this.#scheduleCallback(callback, error);
    this.#chunks.length = 0;
    this.#capturedBytes = 0;
    this.#capturedWrites = 0;
    this.#capturedParser.discard();
    this.#frameParser.discard();
    this.#maybeRestore();
  }

  #scheduleCallback(callback: WriteCallback, error?: Error): void {
    this.#scheduledCallbacks += 1;
    queueMicrotask(() => {
      try {
        callback(error);
      } finally {
        this.#scheduledCallbacks -= 1;
        this.#maybeRestore();
      }
    });
  }

  #attachOutputSettlement(): void {
    this.#output.on("drain", this.#onDrain);
    this.#output.on("error", this.#onError);
    this.#output.on("close", this.#onClose);
  }

  #detachOutputSettlement(): void {
    this.#output.removeListener("drain", this.#onDrain);
    this.#output.removeListener("error", this.#onError);
    this.#output.removeListener("close", this.#onClose);
    this.#waitingForDrain = false;
  }

  #maybeRestore(): void {
    const output = this.#restoreAfterSettle;
    if (output === null || this.pending) return;
    this.#restoreAfterSettle = null;
    try {
      this.restore(output);
    } catch (cause: unknown) {
      this.#restoreError = cause;
    }
  }

  #assertWriteProvenance(output: object): void {
    if (Reflect.get(output, "write") !== this.#observedWriter) {
      throw new Error("stdio output is already owned or its writer changed before capture");
    }
    if (!isOutputWriteMethod(this.#prototypeWriter)) {
      throw new Error("stdio output capture requires a prototype-provenanced write method");
    }
    const descriptor = Object.getOwnPropertyDescriptor(output, "write");
    if (descriptor !== undefined && descriptor.value !== this.#prototypeWriter) {
      throw new Error("stdio output is already owned or its writer provenance is invalid");
    }
    if (this.#observedWriter !== this.#prototypeWriter) {
      throw new Error("stdio output is already owned or its writer provenance is invalid");
    }
  }
}

function createOperation(
  bytes: Uint8Array,
  callbacks: readonly WriteCallback[],
  capturedBytes: number,
): OutputOperation {
  return {
    bytes,
    callbacks,
    capturedBytes,
    done: false,
    error: undefined,
    resolve: undefined,
    reject: undefined,
  };
}

function operationResult(operation: OutputOperation): boolean | Promise<void> {
  if (operation.error !== undefined) throw operation.error;
  if (operation.done) return true;
  return new Promise<void>((resolve, reject) => {
    operation.resolve = resolve;
    operation.reject = reject;
  });
}

function callbackValue(first: unknown, second: unknown): WriteCallback | undefined {
  const callback =
    typeof first === "function" ? first : typeof second === "function" ? second : null;
  if (callback === null) return undefined;
  return (error?: Error): void => {
    Reflect.apply(callback, undefined, error === undefined ? [] : [error]);
  };
}

function inheritedWrite(output: object): unknown {
  let prototype = Reflect.getPrototypeOf(output);
  while (prototype !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "write");
    if (descriptor !== undefined) return descriptor.value;
    prototype = Reflect.getPrototypeOf(prototype);
  }
  return undefined;
}

function isOutputWriteMethod(value: unknown): value is OutputWriteMethod {
  return typeof value === "function";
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
  const { renderOffset } = geometry;
  if (screen.screenMode !== "split-footer" || renderOffset === 0) return bytes;
  return concatBytes([
    encode(`\u001b[1;${renderOffset}r\u001b[?6h\u001b[H`),
    bytes,
    encode("\u001b[?6l\u001b[r"),
  ]);
}

function frameEnvelope(
  bytes: Uint8Array,
  geometry: TerminalScreenGeometry,
  screen: TerminalScreenOptions,
): Uint8Array {
  const { renderOffset, terminalHeight } = geometry;
  if (screen.screenMode !== "split-footer" || renderOffset === 0) return bytes;
  const footerTop = renderOffset + 1;
  return concatBytes([
    encode(`\u001b[${footerTop};${terminalHeight}r\u001b[?6h\u001b[H`),
    bytes,
    encode("\u001b[?6l\u001b[r"),
  ]);
}

function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function asOutputError(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(fallback);
}
