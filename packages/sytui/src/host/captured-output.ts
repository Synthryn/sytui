import type { NativeSessionHandle } from "./native-public-types.ts";
import {
  HeldBytes,
  onHeldOutputExit,
  printHeld,
  terminalLent,
  writesForLoan,
} from "./held-output.ts";
import { encode, toCapturedBytes } from "./captured-bytes.ts";
import {
  asOutputError,
  assertCapacity,
  callbackValue,
  MAX_CAPTURED_OUTPUT_BYTES,
  createOperation,
  inheritedWrite,
  operationResult,
  type OutputOperation,
  type WriteCallback,
} from "./captured-operations.ts";
import { assertWriteProvenance, captureStderr, type OutputWrite } from "./captured-writer.ts";
import { BottomFooter, CursorFooter, type FooterLayout } from "./footer-layout.ts";
import { completeFrameBackground } from "./canvas-background.ts";
import { RegionSafeOutput } from "./region-safe-output.ts";
import { isSizeReadFailure } from "./resize-source.ts";
import {
  screenGeometry,
  type TerminalScreenGeometry,
  type TerminalScreenOptions,
} from "./screen.ts";
import { consoleOutput } from "../core/console-output.ts";
import { concatBytes } from "./stdio-utils.ts";
import { CapturedRows, type CaptureRoute } from "./captured-rows.ts";
import { append } from "../runtime/append.ts";

type CapturedWrite = (...arguments_: unknown[]) => boolean;

interface OutputEvents {
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
}

const CAPTURE_LEASES = new WeakMap<object, symbol>();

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
  #pumping = false;
  /** Background SGR of the last complete frame's first cell; "" for the terminal default. */
  #canvas = "";
  readonly #bottom = new BottomFooter(() => this.#screen);
  /** How the split footer is drawn: at the foot of the screen, or under the cursor. */
  #footer: FooterLayout = this.#bottom;
  #clearOnExit = false;
  #finalizing = false;
  #restorationStarted = false;
  #closed = false;
  #ownsOutput = false;
  #finishClose: (() => Error | undefined) | null = null;
  #releaseInput: (() => Error | undefined) | null = null;
  /** Writes that would draw over an alternate screen, printed once it is left. */
  readonly #held = new HeldBytes();
  readonly #rows = new CapturedRows(this.#held);
  /** What `#chunks` can grow to once their clears are spelled out for the terminal. */
  #chunkCost = 0;
  /** What others wrote while the terminal was lent. */
  readonly #lentWrites = new HeldBytes();
  /** Where a natively owned split footer takes captured rows; `"ended"` once it stops. */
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
    this.#write = (...arguments_: unknown[]): boolean => {
      if (processCapture.current === this) consoleOutput.current?.written("stdout", arguments_);
      return this.#capture(arguments_);
    };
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
    assertWriteProvenance(output, this.#observedWriter, this.#prototypeWriter);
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
      this.#releaseStderr = captureStderr((...arguments_) => {
        consoleOutput.current?.written("stderr", arguments_);
        return this.#capture(arguments_);
      });
      this.#rows.route = processCapture.route ?? this.#rows.route;
    }
    this.#forgetExit = onHeldOutputExit(() => {
      this.#rows.printUnsettled(writeToStdout);
      // Lines still waiting for a frame would end with the process.
      this.#holdUnwritten();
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
    assertCapacity(this.#capturedWrites, this.#capturedBytes, bytes.byteLength);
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

  /** Where the footer starts and what it leaves behind; set before the first write. */
  placeFooter(options: { readonly anchorCursor: boolean; readonly clearOnExit: boolean }): void {
    this.#clearOnExit = options.clearOnExit;
    if (!options.anchorCursor) return;
    this.#footer = new CursorFooter();
    // The cursor's row is unknown, so every captured line is appended as a row.
    this.#rows.route ??= (rows) => this.writeAbove(rows);
  }

  /** Before the terminal goes to someone else: the cursor goes below a kept footer. */
  leaveFooter(clear = false): void {
    if (this.#screen.screenMode !== "split-footer") return;
    this.writeControl(encode(this.#footer.leave(this.#geometry(), clear)));
  }

  /** The terminal was someone else's (a stop, a loan), so the footer has moved. */
  displaceFooter(): void {
    this.#footer.displaced();
  }

  /** The footer changed from `previous` requested rows; the next frame is the caller's. */
  resizeFooter(previous: number): Promise<void> {
    return this.#queueComposed("footer", (geometry) =>
      encode(this.#footer.resize(previous, geometry, this.#canvas)),
    );
  }

  /** Adopt the screen options after a footer height change; queued operations keep their own height. */
  setScreen(screen: TerminalScreenOptions): void {
    this.#screen = screen;
  }

  /** Hold what is written from now on; resolves once the rows already sent have settled. */
  endRows(): Promise<void> {
    return this.#rows.end();
  }

  /**
   * The bytes `bytes` can become once their clears are spelled out for the terminal, which is what
   * they count against the queue's limit; throws when the queue has no room for that.
   */
  #expandedLength(bytes: Uint8Array): number {
    const geometry = this.#geometry();
    return new RegionSafeOutput().transform(
      bytes,
      geometry.renderOffset || geometry.terminalHeight,
      MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes,
    ).byteLength;
  }

  /** Append `rows` at the bottom of the area above the footer, scrolling older rows into scrollback. */
  writeAbove(rows: readonly string[]): Promise<void> {
    if (rows.length === 0) return Promise.resolve();
    const size = this.#expandedLength(encode(rows.join("\r\n")));
    return this.#queueComposed("above", (geometry) => this.#above(rows, geometry), size);
  }

  /**
   * `replaced`, right above the footer, become `rows` from `kept` on. Rows no longer on screen
   * cannot be reached, so then, or with `null` for `replaced`, all is erased and `rows` written
   * again.
   */
  rewriteAbove(
    replaced: readonly string[] | null,
    rows: readonly string[],
    kept: number,
  ): Promise<void> {
    const size = this.#expandedLength(encode(rows.join("\r\n")));
    return this.#queueComposed(
      "rewrite",
      (geometry) => {
        const fresh = rows.slice(kept);
        const rewritten =
          replaced === null ? null : this.#footer.rewrite(replaced, fresh, geometry, this.#canvas);
        if (rewritten !== null) return encode(rewritten);
        const clear = encode(this.#footer.clear(geometry, this.#canvas));
        return concatBytes([clear, this.#above(rows, geometry)]);
      },
      size,
    );
  }

  clearScrollback(): Promise<void> {
    return this.#queueComposed("clear", (geometry) =>
      encode(this.#footer.clear(geometry, this.#canvas)),
    );
  }

  #above(rows: readonly string[], geometry: TerminalScreenGeometry): Uint8Array {
    // Rows are an app's or another writer's text, so their controls are held to the area above.
    const safe = new RegionSafeOutput().transform(
      encode(rows.join("\n")),
      geometry.renderOffset || geometry.terminalHeight,
      // Admitted within the limit when queued; a taller screen since may spell it longer.
      Number.MAX_SAFE_INTEGER,
    );
    const lines = new TextDecoder().decode(safe).split("\n");
    return encode(this.#footer.above(lines, geometry, this.#canvas));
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
    assertCapacity(this.#capturedWrites, this.#capturedBytes, size);
    this.#flushCaptured();
    // Terminals without synchronized output ignore the mode, so the wrap is always safe.
    const build = (geometry: TerminalScreenGeometry): Uint8Array => {
      // A first resize only has to place the footer; its scroll is the growth.
      const placement = this.#footer.place(geometry);
      return concatBytes([
        encode("\u001b[?2026h"),
        encode(placement),
        ...(placement !== "" && name === "footer" ? [] : [compose(geometry)]),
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
    // The stream's own writer, which blocks for as long as a terminal takes nothing.
    const blocks =
      this.#descriptor === undefined &&
      output === process.stdout &&
      process.stdout.isTTY &&
      process.platform !== "win32";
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
    // An app that closed while its terminal was lent wrote nothing more.
    this.#holdUnwritten();
    this.#printHeld(blocks ? writeToStdout : (bytes) => void this.#writeOutput(bytes));
  }

  /** Handle what others wrote while the terminal was lent. */
  returnFromLoan(): void {
    const bytes = this.#lentWrites.take();
    if (bytes !== null) this.#capture([bytes]);
  }

  /** The terminal was given back with every row sent so far on it. */
  rowsWritten(): void {
    this.#rows.written();
  }

  /** Lines that no frame took to the terminal are printed with the held ones. */
  #holdUnwritten(): void {
    this.#releaseDeferredCallbacks();
    this.#flushCaptured();
    for (const operation of this.#queue.splice(0)) {
      if (operation.kind === "captured") this.#held.add(operation.bytes);
      this.#complete(operation);
    }
  }

  #printHeld(write: (bytes: Uint8Array) => void): void {
    this.#held.add(encode(this.#rows.takePartialRow()));
    const lent = this.#lentWrites.take();
    if (lent !== null) this.#held.add(this.#aboveFooter(lent));
    const bytes = this.#held.take();
    if (bytes !== null) write(bytes);
  }

  writeControl(bytes: Uint8Array): void {
    if (this.#screen.screenMode !== "split-footer") {
      this.#writeOutput(bytes);
      return;
    }
    if (this.#failure !== null) throw this.#failure;
    if (this.#closed) throw new Error("stdio output is closed");
    assertCapacity(this.#capturedWrites, this.#capturedBytes, bytes.byteLength);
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
      this.#appendCaptured(tail, tail.byteLength);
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
    if (isSizeReadFailure(cause)) return;
    this.#failAll(asOutputError(cause, "stdio captured output failed"));
  };

  readonly #onClose = (): void => {
    this.#failAll(new Error("stdio output closed before captured output drained"));
  };

  #capture(arguments_: readonly unknown[]): boolean {
    if (this.#failure !== null) throw this.#failure;
    const holding = this.#screen.screenMode !== "split-footer" || this.#rows.route !== null;
    if (!holding && (this.#restorationStarted || this.#closed)) {
      throw new Error("stdio output is closing");
    }
    const callback = callbackValue(arguments_[1], arguments_[2]);
    const chunk = arguments_[0];
    const encoding = typeof arguments_[1] === "string" ? arguments_[1] : undefined;
    const bytes = chunk === undefined ? new Uint8Array() : toCapturedBytes(chunk, encoding);
    if (terminalLent(this.#output)) {
      if (writesForLoan(this.#output)) return this.#writeOutput(bytes, callback);
      this.#lentWrites.add(bytes);
      if (callback !== undefined) queueMicrotask(() => callback());
      return true;
    }
    if (holding) {
      // Held until there is a route, and again once it has ended.
      this.#rows.send(this.#aboveFooter(bytes));
      if (callback !== undefined) queueMicrotask(() => callback());
      return true;
    }
    assertCapacity(this.#capturedWrites, this.#capturedBytes, bytes.byteLength);
    const safe = this.#aboveFooter(bytes);
    // Retain logical controls; expand geometry-dependent erases only at dispatch.
    this.#appendCaptured(safe, this.#expandedLength(safe));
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

  /**
   * What others write reaches a split footer's screen with only the controls that stay in the area
   * above it. Any other screen is left before held writes are printed, so they stay as written.
   */
  #aboveFooter(bytes: Uint8Array): Uint8Array {
    if (this.#screen.screenMode !== "split-footer") return bytes;
    // Held rows and a lent terminal's output are not queued, so the queue's limit is not theirs.
    return this.#capturedParser.transform(bytes, null, Number.MAX_SAFE_INTEGER);
  }

  #releaseDeferredCallbacks(): void {
    append(this.#callbacks, this.#deferredCallbacks.splice(0));
  }

  #appendCaptured(bytes: Uint8Array, cost: number): void {
    if (bytes.byteLength === 0) return;
    if (cost > MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes) {
      throw new RangeError("stdio captured output exceeds its post-transform byte limit");
    }
    this.#chunks.push(bytes);
    this.#chunkCost += cost;
    this.#capturedBytes += cost;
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
      this.#chunkCost,
      retainedWrites,
      "captured",
      this.#footerHeight(),
    );
    this.#chunkCost = 0;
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

  #envelope(operation: OutputOperation, geometry: TerminalScreenGeometry): Uint8Array {
    if (operation.kind === "control") return operation.bytes;
    const bytes = new RegionSafeOutput().transform(
      operation.bytes,
      operation.kind === "frame"
        ? geometry.renderHeight
        : geometry.renderOffset || geometry.terminalHeight,
      Number.MAX_SAFE_INTEGER,
    );
    if (operation.kind === "frame") {
      const frame = this.#footer.frame(bytes, geometry);
      const framed = typeof frame === "string" ? encode(frame) : frame;
      // A cursor footer places itself as part of the frame.
      if (this.#footer !== this.#bottom) return framed;
      return concatBytes([encode(this.#footer.place(geometry)), framed]);
    }
    return concatBytes([
      encode(this.#footer.place(geometry)),
      this.#bottom.captured(bytes, geometry),
    ]);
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
        const tail = this.#capturedParser.finish(MAX_CAPTURED_OUTPUT_BYTES - this.#capturedBytes);
        this.#appendCaptured(tail, tail.byteLength);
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
        if (this.#ownsOutput && this.#failure === null) this.leaveFooter(this.#clearOnExit);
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

/**
 * Gives the terminal back through `session`. The session writes the rows already routed to it
 * first, so they are on screen and not to be printed again.
 */
export function suspendWithRows(
  session: Pick<NativeSessionHandle, "suspendTerminal"> | null,
): void {
  if (session?.suspendTerminal === undefined) return;
  session.suspendTerminal();
  processCapture.current?.rowsWritten();
}

function writeToStdout(bytes: Uint8Array): void {
  printHeld(1, bytes);
}
