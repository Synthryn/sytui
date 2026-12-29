import {
  HeldBytes,
  onHeldOutputExit,
  writeAll,
  plainRow,
  terminalLent,
  writesForLoan,
} from "./held-output.ts";
import {
  capturedEnvelope,
  encode,
  footerPlacement,
  frameEnvelope,
  scrollRegion,
  toCapturedBytes,
} from "./captured-bytes.ts";
import { completeFrameBackground } from "./canvas-background.ts";
import { RegionSafeOutput } from "./region-safe-output.ts";
import {
  screenGeometry,
  type TerminalScreenGeometry,
  type TerminalScreenOptions,
} from "./screen.ts";
import { concatBytes } from "./stdio-utils.ts";

type OutputWrite = (bytes: Uint8Array, callback?: WriteCallback) => boolean;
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
  readonly retainedWrites: number;
  readonly kind: "captured" | "frame" | "control" | "composed";
  /** Requested footer height when the operation was queued; its bytes are laid out for it. */
  readonly footerHeight: number;
  /** Builds the final bytes from the dispatch-time geometry, for operations that move the screen. */
  readonly compose: ((geometry: TerminalScreenGeometry) => Uint8Array) | undefined;
  callbackSettled: boolean;
  returned: boolean;
  drained: boolean;
  done: boolean;
  error: Error | undefined;
  resolve: (() => void) | undefined;
  reject: ((error: Error) => void) | undefined;
}

type OutputWriteMethod = (...arguments_: unknown[]) => unknown;
const CAPTURE_LEASES = new WeakMap<object, symbol>();

export function createOutputWriter(output: object): OutputWrite {
  const value = Reflect.get(output, "write") as unknown;
  if (!isOutputWriteMethod(value)) throw new TypeError("stdio output must be writable");
  return (bytes: Uint8Array, callback?: WriteCallback): boolean => {
    const result = Reflect.apply(
      value,
      output,
      callback === undefined ? [bytes] : [bytes, callback],
    );
    if (typeof result !== "boolean") {
      throw new TypeError("stdio output write must return boolean");
    }
    return result;
  };
}

export type CaptureRoute = (rows: readonly string[]) => void | Promise<void>;

/** Captures external writes without intercepting the session's own frames. */
export class CapturedOutput {
  readonly #writeOutput: OutputWrite;
  readonly #output: OutputEvents;
  readonly #geometry: () => TerminalScreenGeometry;
  #screen: TerminalScreenOptions;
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
  #bufferedWrites = 0;
  #placed = false;
  #pumping = false;
  /** Background SGR of the last complete frame's first cell; "" for the terminal default. */
  #canvas = "";
  #finalizing = false;
  #restorationStarted = false;
  #closed = false;
  #ownsOutput = false;
  #finishClose: (() => Error | undefined) | null = null;
  #releaseInput: (() => Error | undefined) | null = null;
  /** Writes that would draw over an alternate screen, printed once it is left. */
  readonly #held = new HeldBytes();
  /** What others wrote while the terminal was lent. */
  readonly #lentWrites = new HeldBytes();
  /** Where a natively owned split footer takes captured rows; `"ended"` once it stops. */
  #route: CaptureRoute | "ended" | null = null;
  #routed: Promise<void> = Promise.resolve();
  readonly #unsettled = new Set<{ readonly text: string }>();
  #partialRow = "";
  readonly #decoder = new TextDecoder();
  #releaseStderr: (() => void) | null = null;
  #forgetExit: (() => void) | null = null;
  readonly #restoration = Promise.withResolvers<void>();

  constructor(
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

  activate(): void {
    this.#ownsOutput = true;
    if (this.#screen.screenMode === "split-footer") this.#attachOutputSettlement();
  }

  get write(): CapturedWrite {
    return this.#write;
  }

  get pending(): boolean {
    return (
      this.#bufferedWrites > 0 ||
      this.#active !== null ||
      this.#queue.length > 0 ||
      this.#chunks.length > 0 ||
      this.#callbacks.length > 0 ||
      this.#deferredCallbacks.length > 0 ||
      this.#scheduledCallbacks > 0 ||
      !this.#capturedParser.settled
    );
  }

  /** Settles once a deferred split-footer restoration has finished. */
  get restored(): Promise<void> {
    return this.#restoration.promise;
  }

  get restoreError(): unknown {
    return this.#restoreError ?? this.#failure;
  }

  patch(output: object): void {
    if (this.#patched || this.#screen.externalOutputMode !== "capture-stdout") return;
    const processTerminal = output === process.stdout && process.stdout.isTTY;
    // Holding is for the process's own terminal; a writer something else already replaced stays.
    if (
      this.#screen.screenMode !== "split-footer" &&
      !(processTerminal && Reflect.get(output, "write") === this.#prototypeWriter)
    ) {
      return;
    }
    const lease = CAPTURE_LEASES.get(output);
    if (lease !== undefined && lease !== this.#owner) {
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
    CAPTURE_LEASES.set(output, this.#owner);
    this.#patched = true;
    if (!processTerminal) return;
    processCapture.current = this;
    if (this.#screen.screenMode === "split-footer") {
      this.#releaseStderr = this.#captureStderr();
      this.#route = processCapture.route ?? null;
    }
    this.#forgetExit = onHeldOutputExit(() => {
      // Rows sent but not settled may be lost with the process: print them, at worst twice.
      for (const rows of this.#unsettled) writeToStdout(encode(rows.text));
      this.#unsettled.clear();
      // Lines still waiting for a frame would end with the process.
      for (const operation of this.#queue) {
        if (operation.kind === "captured") this.#held.add(operation.bytes);
      }
      for (const chunk of this.#chunks) this.#held.add(chunk);
      this.#printHeld(writeToStdout);
    });
  }

  flush(): void {
    const operation = this.#flushCaptured();
    this.#pump();
    if (operation?.error !== undefined) throw operation.error;
  }

  /** Write past the capture, for bytes printed while the session closes. */
  writeFinal(bytes: Uint8Array, callback: WriteCallback): void {
    this.#writeOutput(bytes, callback);
  }

  writeFrame(bytes: Uint8Array): boolean | Promise<void> {
    if (this.#screen.screenMode !== "split-footer") return this.#writeOutput(bytes);
    if (this.#failure !== null) throw this.#failure;
    if (this.#closed || this.#restoreAfterSettle !== null)
      throw new Error("stdio output is closing");
    this.#assertCapacity(bytes.byteLength);
    this.#canvas = completeFrameBackground(bytes) ?? this.#canvas;
    const safe = this.#frameParser.transform(
      bytes,
      null,
      MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes,
    );
    this.#flushCaptured();
    const operation = createOperation(safe, [], safe.byteLength, 1, "frame", this.#footerHeight());
    this.#capturedBytes += safe.byteLength;
    this.#capturedWrites += 1;
    this.#queue.push(operation);
    this.#pump();
    return operationResult(operation);
  }

  /**
   * The footer changed from `previous` requested rows to the current screen's. Growing scrolls the region above
   * up first so its bottom rows enter scrollback instead of being overwritten; shrinking clears
   * the rows the footer gave up. The new height is the current screen's; the next frame is the caller's.
   */
  resizeFooter(previous: number): Promise<void> {
    return this.#queueComposed("footer", (geometry) => {
      const canvas = this.#canvas;
      const height = geometry.terminalHeight;
      const before = Math.min(previous, height);
      const after = geometry.effectiveFooterHeight;
      if (after > before) {
        const above = height - before;
        // Line feeds at the region's bottom margin scroll through the terminal's own scrollback path.
        return encode(
          `\u001b[0m${canvas}${scrollRegion(1, above)}\u001b[${above};1H${"\n".repeat(after - before)}\u001b[0m\u001b[r`,
        );
      }
      let erase = `\u001b[0m${canvas}`;
      for (let row = height - before + 1; row <= height - after; row += 1) {
        erase += `\u001b[${row};1H\u001b[2K`;
      }
      return encode(`${erase}\u001b[0m`);
    });
  }

  /** Adopt the screen options after a footer height change; queued operations keep their own height. */
  setScreen(screen: TerminalScreenOptions): void {
    this.#screen = screen;
  }

  /** Append `rows` at the bottom of the area above the footer, scrolling older rows into scrollback. */
  writeAbove(rows: readonly string[]): Promise<void> {
    if (rows.length === 0) return Promise.resolve();
    // A row may end in a reset, so the canvas background is set again before each scroll.
    const text = encode(rows.map((row) => `${this.#canvas}\r\n${row}`).join(""));
    return this.#queueComposed(
      "above",
      (geometry) => {
        const bottom = geometry.renderOffset || geometry.terminalHeight;
        const safe = new RegionSafeOutput().transform(text, bottom, MAX_CAPTURED_OUTPUT_BYTES);
        return concatBytes([
          encode(`\u001b[0m${scrollRegion(1, bottom)}\u001b[${bottom};1H`),
          safe,
          encode("\u001b[0m\u001b[r"),
        ]);
      },
      text.byteLength,
    );
  }

  /** Clear the screen and the terminal's scrollback. */
  clearScrollback(): Promise<void> {
    return this.#queueComposed("clear", () =>
      encode(`\u001b[0m\u001b[r${this.#canvas}\u001b[2J\u001b[3J\u001b[H\u001b[0m`),
    );
  }

  #queueComposed(
    name: string,
    compose: (geometry: TerminalScreenGeometry) => Uint8Array,
    size = 0,
  ): Promise<void> {
    if (this.#screen.screenMode !== "split-footer") {
      return Promise.reject(new TypeError(`${name} requires split-footer screen mode`));
    }
    if (this.#failure !== null) throw this.#failure;
    if (this.#closed || this.#restoreAfterSettle !== null)
      throw new Error("stdio output is closing");
    this.#assertCapacity(size);
    this.#flushCaptured();
    // Terminals without synchronized output ignore the mode, so the wrap is always safe.
    const build = (geometry: TerminalScreenGeometry): Uint8Array => {
      // A first resize only has to place the footer; its scroll is the growth.
      const placement = this.#place(geometry);
      return concatBytes([
        encode("\u001b[?2026h"),
        ...(placement === null ? [] : [placement]),
        ...(placement !== null && name === "footer" ? [] : [compose(geometry)]),
        encode("\u001b[?2026l"),
      ]);
    };
    const operation = createOperation(
      new Uint8Array(),
      [],
      size,
      1,
      "composed",
      this.#footerHeight(),
      build,
    );
    this.#capturedBytes += size;
    this.#capturedWrites += 1;
    this.#queue.push(operation);
    this.#pump();
    return Promise.resolve(operationResult(operation)).then(() => undefined);
  }

  restore(output: object): void {
    if (!this.#patched) return;
    this.#releaseStderr?.();
    this.#releaseStderr = null;
    this.#forgetExit?.();
    this.#forgetExit = null;
    if (processCapture.current === this) delete processCapture.current;
    this.#detachOutputSettlement();
    if (CAPTURE_LEASES.get(output) !== this.#owner) {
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
    this.#printHeld((bytes) => void this.#writeOutput(bytes));
  }

  /** Handle what others wrote while the terminal was lent. */
  returnFromLoan(): void {
    const bytes = this.#lentWrites.take();
    if (bytes !== null) this.#capture([bytes]);
  }

  /** Hold what is written from now on; resolves once the rows already sent have settled. */
  endRows(): Promise<void> {
    if (this.#partialRow !== "") this.#sendRows(encode("\n"));
    this.#route = "ended";
    return this.#routed;
  }

  #sendRows(bytes: Uint8Array): void {
    const route = this.#route;
    if (typeof route !== "function") return this.#held.add(bytes);
    const rows = (this.#partialRow + this.#decoder.decode(bytes, { stream: true })).split("\n");
    this.#partialRow = rows.pop() ?? "";
    if (rows.length === 0) return;
    const plain = rows.map(plainRow);
    // Sent before this returns: the process may exit right after the write.
    const sent = { text: `${plain.join("\r\n")}\r\n` };
    this.#unsettled.add(sent);
    this.#routed = new Promise<void>((resolve) => {
      resolve(route(plain));
    }).then(
      () => void this.#unsettled.delete(sent),
      () => {
        if (this.#unsettled.delete(sent)) this.#held.add(encode(sent.text));
      },
    );
  }

  #printHeld(write: (bytes: Uint8Array) => void): void {
    this.#held.add(encode(plainRow(this.#partialRow)));
    this.#partialRow = "";
    const lent = this.#lentWrites.take();
    if (lent !== null) this.#held.add(lent);
    const bytes = this.#held.take();
    if (bytes !== null) write(bytes);
  }

  /** Stderr joins the captured stream, so that both stay in order above the footer. */
  #captureStderr(): (() => void) | null {
    if (!process.stderr.isTTY || Object.hasOwn(process.stderr, "write")) return null;
    const stderr = process.stderr;
    Object.defineProperty(stderr, "write", {
      configurable: true,
      writable: true,
      value: this.#write,
    });
    return () => {
      if (Reflect.get(stderr, "write") === this.#write) Reflect.deleteProperty(stderr, "write");
    };
  }

  writeControl(bytes: Uint8Array): void {
    if (this.#screen.screenMode !== "split-footer") {
      this.#writeOutput(bytes);
      return;
    }
    if (this.#failure !== null) throw this.#failure;
    if (this.#closed) throw new Error("stdio output is closed");
    this.#assertCapacity(bytes.byteLength);
    this.#capturedBytes += bytes.byteLength;
    this.#capturedWrites += 1;
    const operation = createOperation(
      bytes,
      [],
      bytes.byteLength,
      1,
      "control",
      this.#footerHeight(),
    );
    this.#queue.push(operation);
    this.#pump();
    if (operation.error !== undefined) throw operation.error;
  }

  restoreWhenSettled(
    output: object,
    finishClose: () => Error | undefined,
    releaseInput: () => Error | undefined,
  ): void {
    // Whatever is written while closing belongs to the restored terminal.
    this.#releaseStderr?.();
    this.#releaseStderr = null;
    if (this.#restoreAfterSettle !== null || this.#closed) return;
    this.#restoreAfterSettle = output;
    this.#finishClose = finishClose;
    this.#releaseInput = releaseInput;
    try {
      const tail = this.#capturedParser.finish(MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes);
      this.#appendCaptured(tail);
      this.#releaseDeferredCallbacks();
      this.#flushCaptured();
      this.#frameParser.finish(MAX_CAPTURED_OUTPUT_BYTES);
    } catch (cause: unknown) {
      this.#failAll(asOutputError(cause, "stdio captured output could not be finalized"));
    }
    this.#pump();
  }

  readonly #onDrain = (): void => {
    if (this.#active === null) return;
    this.#active.drained = true;
    this.#settleActive();
  };

  readonly #onError = (cause: unknown): void => {
    this.#failAll(asOutputError(cause, "stdio captured output failed"));
  };

  readonly #onClose = (): void => {
    this.#failAll(new Error("stdio output closed before captured output drained"));
  };

  #capture(arguments_: readonly unknown[]): boolean {
    if (this.#failure !== null) throw this.#failure;
    const holding = this.#screen.screenMode !== "split-footer" || this.#route !== null;
    if (!holding && (this.#restorationStarted || this.#closed)) {
      throw new Error("stdio output is closing");
    }
    const callback = callbackValue(arguments_[1], arguments_[2]);
    const chunk = arguments_[0];
    const encoding = typeof arguments_[1] === "string" ? arguments_[1] : undefined;
    const bytes = chunk === undefined ? new Uint8Array() : toCapturedBytes(chunk, encoding);
    if (terminalLent()) {
      if (writesForLoan()) return this.#writeOutput(bytes, callback);
      this.#lentWrites.add(bytes);
      if (callback !== undefined) queueMicrotask(() => callback());
      return true;
    }
    if (holding) {
      if (typeof this.#route === "function") this.#sendRows(bytes);
      else this.#held.add(bytes);
      if (callback !== undefined) queueMicrotask(() => callback());
      return true;
    }
    this.#assertCapacity(bytes.byteLength);
    const safe = this.#capturedParser.transform(
      bytes,
      null,
      MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes,
    );
    // Retain logical controls; expand geometry-dependent erases only at dispatch.
    const geometry = this.#geometry();
    new RegionSafeOutput().transform(
      safe,
      geometry.renderOffset || geometry.terminalHeight,
      MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes,
    );
    this.#appendCaptured(safe);
    this.#capturedWrites += 1;
    this.#bufferedWrites += 1;
    if (callback !== undefined) this.#deferredCallbacks.push(callback);
    if (this.#capturedParser.settled) this.#releaseDeferredCallbacks();
    if (this.#restoreAfterSettle !== null) {
      this.#flushCaptured();
      this.#pump();
    }
    return !this.#waitingForDrain;
  }

  #assertCapacity(bytes: number): void {
    if (this.#capturedWrites >= MAX_CAPTURED_WRITES) {
      throw new RangeError("stdio captured output exceeds its write limit");
    }
    if (bytes > MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes) {
      throw new RangeError("stdio captured output exceeds its post-transform byte limit");
    }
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
    if (this.#chunks.length === 0 && this.#callbacks.length === 0 && this.#bufferedWrites === 0)
      return undefined;
    const payload = concatBytes(this.#chunks.splice(0));
    const callbacks = this.#callbacks.splice(0);
    // Fragment callbacks stay retained until the parser has a complete control.
    const retainedWrites = this.#bufferedWrites - this.#deferredCallbacks.length;
    this.#bufferedWrites -= retainedWrites;
    const operation = createOperation(
      payload,
      callbacks,
      payload.byteLength,
      retainedWrites,
      "captured",
      this.#footerHeight(),
    );
    this.#queue.push(operation);
    return operation;
  }

  #pump(): void {
    if (this.#pumping || this.#finalizing || this.#scheduledCallbacks > 0) return;
    this.#pumping = true;
    try {
      while (this.#active === null && this.#queue.length > 0 && this.#scheduledCallbacks === 0) {
        const operation = this.#queue.shift();
        if (operation === undefined) break;
        if (this.#failure !== null) {
          operation.error = this.#failure;
          this.#complete(operation);
          continue;
        }
        this.#active = operation;
        try {
          const geometry = this.#geometryFor(operation);
          const enveloped =
            operation.compose !== undefined
              ? operation.compose(geometry)
              : this.#envelope(operation, geometry);
          if (enveloped.byteLength > MAX_CAPTURED_OUTPUT_BYTES) {
            throw new RangeError("stdio captured output exceeds its post-transform byte limit");
          }
          const accepted = this.#writeOutput(enveloped, (error?: Error): void => {
            const settle = (): void => {
              operation.callbackSettled = true;
              if (error !== undefined && error !== null) this.#failAll(error);
              this.#settleActive();
            };
            // Node emits write errors after invoking the callback. Keep ownership
            // and error listeners until that callback stack has returned.
            if (operation.returned) queueMicrotask(settle);
            else settle();
          });
          this.#waitingForDrain = !accepted && !operation.drained;
        } catch (cause: unknown) {
          operation.callbackSettled = true;
          this.#failAll(asOutputError(cause, "stdio captured output failed"));
        }
        operation.returned = true;
        this.#settleActive();
      }
    } finally {
      this.#pumping = false;
    }
    this.#maybeRestore();
  }

  /** The bytes that make room for the footer, once, before the first thing drawn around it. */
  #place(geometry: TerminalScreenGeometry): Uint8Array | null {
    if (this.#placed || this.#screen.screenMode !== "split-footer") return null;
    this.#placed = true;
    return footerPlacement(geometry);
  }

  #envelope(operation: OutputOperation, geometry: TerminalScreenGeometry): Uint8Array {
    if (operation.kind === "control") return operation.bytes;
    const bytes = new RegionSafeOutput().transform(
      operation.bytes,
      operation.kind === "frame"
        ? geometry.renderHeight
        : geometry.renderOffset || geometry.terminalHeight,
      MAX_CAPTURED_OUTPUT_BYTES,
    );
    const placement = this.#place(geometry);
    const enveloped =
      operation.kind === "frame"
        ? frameEnvelope(bytes, geometry)
        : capturedEnvelope(bytes, geometry, this.#screen);
    return placement === null ? enveloped : concatBytes([placement, enveloped]);
  }

  #footerHeight(): number {
    return this.#geometry().footerHeight;
  }

  /** The geometry an operation was queued under, on the terminal's size now. */
  #geometryFor(operation: OutputOperation): TerminalScreenGeometry {
    const live = this.#geometry();
    if (operation.footerHeight === live.footerHeight) return live;
    return screenGeometry(
      { ...this.#screen, footerHeight: operation.footerHeight },
      { columns: live.terminalWidth, rows: live.terminalHeight },
    );
  }

  #settleActive(): void {
    const operation = this.#active;
    if (operation === null || !operation.returned || !operation.callbackSettled) return;
    if (this.#failure === null && this.#waitingForDrain && !operation.drained) return;
    this.#waitingForDrain = false;
    this.#active = null;
    operation.error = this.#failure ?? undefined;
    this.#complete(operation);
    this.#pump();
  }

  #complete(operation: OutputOperation): void {
    operation.done = true;
    if (operation.error === undefined) operation.resolve?.();
    else operation.reject?.(operation.error);
    if (operation.callbacks.length === 0) {
      this.#capturedBytes -= operation.capturedBytes;
      this.#capturedWrites -= operation.retainedWrites;
      return;
    }
    this.#scheduledCallbacks += 1;
    queueMicrotask(() => {
      try {
        for (const callback of operation.callbacks) {
          try {
            callback(operation.error);
          } catch (cause: unknown) {
            this.#failAll(asOutputError(cause, "stdio captured callback failed"));
          }
        }
      } finally {
        this.#capturedBytes -= operation.capturedBytes;
        this.#capturedWrites -= operation.retainedWrites;
        this.#scheduledCallbacks -= 1;
        this.#pump();
      }
    });
  }

  #failAll(error: Error): void {
    this.#failure ??= error;
    this.#capturedParser.discard();
    this.#frameParser.discard();
    this.#releaseDeferredCallbacks();
    this.#flushCaptured();
    // An error/drain event is not the callback for the in-flight write.
    this.#settleActive();
    this.#pump();
  }

  #attachOutputSettlement(): void {
    this.#output.on("drain", this.#onDrain);
    this.#output.on("error", this.#onError);
    this.#output.on("close", this.#onClose);
  }

  #detachOutputSettlement(): void {
    for (const [event, listener] of [
      ["drain", this.#onDrain],
      ["error", this.#onError],
      ["close", this.#onClose],
    ] as const) {
      try {
        this.#output.removeListener(event, listener);
      } catch (cause: unknown) {
        this.#restoreError ??= asOutputError(cause, "stdio output listener cleanup failed");
      }
    }
    this.#waitingForDrain = false;
  }

  #maybeRestore(): void {
    const output = this.#restoreAfterSettle;
    if (
      output === null ||
      this.#finalizing ||
      this.#active !== null ||
      this.#queue.length > 0 ||
      this.#scheduledCallbacks > 0
    )
      return;
    if (this.pending) {
      try {
        this.#appendCaptured(
          this.#capturedParser.finish(MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes),
        );
        this.#releaseDeferredCallbacks();
        this.#flushCaptured();
      } catch (cause: unknown) {
        this.#failAll(asOutputError(cause, "stdio captured output could not be finalized"));
      }
      this.#pump();
      return;
    }
    if (!this.#restorationStarted) {
      this.#restorationStarted = true;
      this.#finalizing = true;
      try {
        if (
          this.#ownsOutput &&
          this.#screen.screenMode === "split-footer" &&
          this.#failure === null
        ) {
          // Leave the last footer frame in place and start the shell line below it.
          this.writeControl(
            encode(`\u001b[0m\u001b[?6l\u001b[r\u001b[${this.#geometry().terminalHeight};1H\r\n`),
          );
        }
        const closeError = this.#finishClose?.();
        this.#restoreError ??= closeError ?? null;
      } catch (cause: unknown) {
        this.#restoreError = asOutputError(cause, "stdio output restoration failed");
      } finally {
        this.#finalizing = false;
      }
      this.#pump();
      return;
    }
    this.#restoreAfterSettle = null;
    this.#finishClose = null;
    this.#closed = true;
    try {
      const inputError = this.#releaseInput?.();
      this.#restoreError ??= inputError ?? null;
    } catch (cause: unknown) {
      this.#restoreError = asOutputError(cause, "stdio output restoration failed");
    }
    this.#releaseInput = null;
    try {
      this.restore(output);
    } catch (cause: unknown) {
      this.#restoreError = asOutputError(cause, "stdio output restoration failed");
    } finally {
      if (this.#ownsOutput) this.#detachOutputSettlement();
      this.#restoration.resolve();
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
  retainedWrites: number,
  kind: OutputOperation["kind"],
  footerHeight: number,
  compose?: OutputOperation["compose"],
): OutputOperation {
  return {
    bytes,
    callbacks,
    capturedBytes,
    retainedWrites,
    kind,
    footerHeight,
    compose,
    callbackSettled: false,
    returned: false,
    drained: false,
    done: false,
    error: undefined,
    resolve: undefined,
    reject: undefined,
  };
}

function operationResult(operation: OutputOperation): boolean | Promise<void> {
  if (operation.error !== undefined) throw operation.error;
  if (operation.done) return true;
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  operation.resolve = resolve;
  operation.reject = reject;
  return promise;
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

function asOutputError(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(fallback);
}

/** The capture holding the process's own stdout, and where a split footer sends its rows. */
const processCapture: { current?: CapturedOutput; route?: CaptureRoute } = {};

/**
 * Route the process's captured output as rows once a split footer captures it, which is after the
 * native session exists. The returned function stops that and resolves once the rows have settled.
 */
export function routeCapturedOutput(route: CaptureRoute): () => Promise<void> {
  processCapture.route = route;
  return async () => {
    if (processCapture.route !== route) return;
    delete processCapture.route;
    await processCapture.current?.endRows();
  };
}

function writeToStdout(bytes: Uint8Array): void {
  writeAll(1, bytes);
}
