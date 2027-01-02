import type { NodeHostClock } from "./host-node-contracts.ts";
import type {
  NodeTerminalHandle,
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
  NodeTerminalHandleReadResult,
} from "./host-node.ts";
import { resizeDimensions, sameDimensions } from "./stdio-dimensions.ts";
import { StdioInputLifecycle } from "./stdio-input-lifecycle.ts";
import { StdioInputFraming, type StdioWaitingInput } from "./stdio-framing.ts";
import { StdioLifecycle, type StdioLoanHooks } from "./stdio-lifecycle.ts";
import type { TerminalLoan } from "./terminal-loan.ts";
import { StdioOutputIo } from "./stdio-io.ts";
import type { StdioProcessSignal } from "./stdio-signals.ts";
import { StalledInterruptWatch } from "./stalled-interrupt-watch.ts";
import { resolveStdioTerminalConfiguration } from "./stdio-validation.ts";
import {
  normalizeFooterHeight,
  screenGeometry,
  type ExternalOutputMode,
  type ScreenMode,
  type TerminalScreenGeometry,
  type TerminalScreenOptions,
} from "./screen.ts";
import type { WriterSink } from "./writer.ts";
import type {
  PlatformOpenPlan,
  PlatformTeardownPlan,
  TerminalDimensions,
} from "./platform-adapter.ts";
import type { ModeLeaseManager } from "./mode-lease.ts";

export type { StdioProcessSignal } from "./stdio-signals.ts";

export interface StdioInputStream {
  readonly columns?: number;
  readonly isRaw?: boolean;
  /** Return whether the stream is paused when the host supports flow inspection. */
  readonly isPaused?: () => boolean;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  setRawMode?(enabled: boolean): unknown;
}

/** Controls whether the terminal host may change stdin flow state. */
export type StdioInputOwnership = "borrowed" | "owned";

export interface StdioOutputStream {
  readonly columns?: number;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  /** Split-footer writers must settle every write callback; drain only signals capacity. */
  write(
    bytes: Uint8Array | string,
    encodingOrCallback?: string | ((error?: Error) => void),
    callback?: (error?: Error) => void,
  ): boolean;
}

/** Explicit owner for POSIX resize notifications such as process SIGWINCH. */
export interface StdioResizeSource {
  readonly columns?: number;
  readonly rows?: number;
  on(event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown;
}

export interface StdioSignalSource {
  on(event: StdioProcessSignal, listener: () => void): unknown;
  removeListener(event: StdioProcessSignal, listener: () => void): unknown;
  /** Signals known to be supported by this process boundary. */
  readonly supportedSignals?: readonly StdioProcessSignal[];
}

export interface StdioJobControlSignalSource {
  on(event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown;
  removeListener(event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown;
}

export interface StdioTerminalOptions {
  /** Trusted initial dimensions supplied by the owning host boundary. */
  readonly dimensions?: TerminalDimensions;
  readonly input?: StdioInputStream;
  /**
   * `owned` starts and pauses stdin for the terminal lifecycle. `borrowed`
   * leaves an already-flowing stream untouched and restores an observed paused
   * state when the terminal closes. Owned is the compatibility default.
   */
  readonly inputOwnership?: StdioInputOwnership;
  /** Override stream TTY detection when the host has already validated it. */
  readonly inputIsTTY?: boolean;
  readonly modes?: Readonly<{
    readonly alternateScreen?: boolean;
    readonly bracketedPaste?: boolean;
    readonly cursor?: boolean;
    readonly mouse?: boolean;
  }>;
  readonly output?: StdioOutputStream;
  /** Override stream TTY detection when the host has already validated it. */
  readonly outputIsTTY?: boolean;
  /** Whether this is the terminal the process was started on; told from the streams by default. */
  readonly processTerminal?: boolean;
  /** Select which terminal region the session owns. */
  readonly screenMode?: ScreenMode;
  /** Requested footer rows when `screenMode` is `split-footer`. */
  readonly footerHeight?: number;
  /** Route writes through the configured output stream. */
  readonly externalOutputMode?: ExternalOutputMode;
  readonly rawMode?: boolean;
  /** Logical surface identity shared with a TerminalSession lease. */
  readonly surfaceId?: string;
  /** Opt into synchronous mode restoration around job-control signals. */
  readonly jobControl?: boolean;
  /** Optional owner callback that performs the actual process stop after restore. */
  readonly jobControlStop?: () => void;
  /** Runs after physical modes are reacquired when the process resumes. */
  readonly jobControlResume?: () => void;
  /**
   * Optional controlling-terminal resize source. The host owns the source and
   * must provide a SIGWINCH-compatible event; no process listener is installed
   * unless this boundary is explicitly supplied.
   */
  readonly resizeSource?: StdioResizeSource;
  /**
   * Opt into a low-level process signal boundary. The high-level facade does
   * not pass this option: `run` owns process signals and
   * `createTerminalAppFacade` is explicitly caller-managed.
   */
  readonly signalSource?: StdioSignalSource;
  /** Explicit owner for job-control signal restoration and resume. */
  readonly jobControlSource?: StdioJobControlSignalSource;
  /** Runs when a Ctrl+C has waited unread because the terminal stopped taking output. */
  readonly onStalledInterrupt?: () => void;
  /** Stamps when input arrives; pass the host clock so arrival and read times compare. */
  readonly clock?: NodeHostClock;
}

export type StdioJobControlCapability = "disabled" | "restore-only" | "stop-and-restore";

export interface StdioTerminal {
  readonly handle: StdioTerminalHandle;
  /** Physical mode ownership shared with the owning TerminalSession. */
  readonly modes: ModeLeaseManager;
  readonly screenMode: ScreenMode;
  readonly footerHeight: number;
  readonly requestedFooterHeight: number;
  readonly externalOutputMode: ExternalOutputMode;
  readonly sink: WriterSink;
}

/** Kept off the public handle; lending goes through `lendStdioTerminal`. */
const LIFECYCLES = new WeakMap<object, StdioLifecycle>();

export function lendStdioTerminal(
  handle: StdioTerminalHandle,
  hooks: StdioLoanHooks,
): Promise<TerminalLoan> {
  const lifecycle = LIFECYCLES.get(handle);
  if (lifecycle === undefined) return Promise.reject(new Error("unknown stdio terminal handle"));
  return lifecycle.lend(hooks);
}

export class StdioTerminalHandle implements NodeTerminalHandle {
  readonly #input: StdioInputStream;
  readonly #inputFlow: StdioInputLifecycle;
  readonly #inputIsTTY: boolean;
  readonly #framing: StdioInputFraming;
  readonly #interruptWatch: StalledInterruptWatch | null;
  readonly #lifecycle: StdioLifecycle;
  readonly #output: StdioOutputStream;
  readonly #outputIsTTY: boolean;
  readonly #outputIo: StdioOutputIo;
  #screen: TerminalScreenOptions;
  readonly #jobControl: boolean;
  readonly #jobControlStop: (() => void) | null;
  readonly #resizeSource: StdioResizeSource | null;
  #dimensions: TerminalDimensions;
  /** A stream resize was handled in the current turn: its SIGWINCH is not a second one. */
  #resizedThisTurn = false;
  #geometry: TerminalScreenGeometry;

  constructor(options: StdioTerminalOptions = {}) {
    const configuration = resolveStdioTerminalConfiguration(options);
    this.#input = configuration.input;
    this.#inputFlow = new StdioInputLifecycle(this.#input, configuration.inputOwnership);
    this.#inputIsTTY = configuration.inputIsTTY;
    this.#output = configuration.output;
    this.#outputIsTTY = configuration.outputIsTTY;
    this.#screen = configuration.screen;
    this.#jobControl = configuration.jobControl;
    this.#jobControlStop = configuration.jobControlStop;
    this.#resizeSource = configuration.resizeSource;
    this.#dimensions = configuration.dimensions;
    this.#geometry = configuration.geometry;
    this.#framing = new StdioInputFraming(configuration.clock, (hold) => {
      this.#lifecycle.holdInput(hold);
    });
    this.#interruptWatch =
      options.onStalledInterrupt === undefined
        ? null
        : new StalledInterruptWatch(options.onStalledInterrupt);
    this.#outputIo = new StdioOutputIo({
      getGeometry: () => this.#geometry,
      input: this.#input,
      output: this.#output,
      screen: this.#screen,
    });
    this.#lifecycle = new StdioLifecycle({
      framing: this.#framing,
      input: this.#input,
      inputFlow: this.#inputFlow,
      inputIsTTY: this.#inputIsTTY,
      interruptWatch: this.#interruptWatch,
      jobControl: configuration.jobControl,
      jobControlResume: configuration.jobControlResume,
      jobControlSource: configuration.jobControlSource,
      jobControlStop: configuration.jobControlStop,
      modes: configuration.modes,
      onResize: (...arguments_) => this.#onResize(arguments_),
      output: this.#output,
      outputIo: this.#outputIo,
      outputIsTTY: this.#outputIsTTY,
      processTerminal: configuration.processTerminal,
      rawMode: configuration.rawMode,
      resizeSource: this.#resizeSource,
      screenMode: this.#screen.screenMode,
      signalSource: configuration.signalSource,
      surfaceId: configuration.surfaceId,
    });
    LIFECYCLES.set(this, this.#lifecycle);
  }

  get sink(): WriterSink {
    return this.#outputIo.sink;
  }

  get inputOwnership(): StdioInputOwnership {
    return this.#inputFlow.ownership;
  }

  get modes(): ModeLeaseManager {
    return this.#outputIo.modes;
  }

  get screenMode(): ScreenMode {
    return this.#screen.screenMode;
  }

  get footerHeight(): number {
    return this.#geometry.effectiveFooterHeight;
  }

  get requestedFooterHeight(): number {
    return this.#screen.footerHeight;
  }

  get externalOutputMode(): ExternalOutputMode {
    return this.#screen.externalOutputMode;
  }

  get geometry(): TerminalScreenGeometry {
    return this.#geometry;
  }

  /**
   * Change the split-footer height. Growing scrolls the rows above up into scrollback; shrinking
   * clears the freed rows. Output queued earlier keeps the height it was queued under.
   */
  setFooterHeight(rows: number): Promise<void> {
    if (this.#screen.screenMode !== "split-footer") {
      return Promise.reject(new TypeError("footer height can only change in split-footer mode"));
    }
    const screen = Object.freeze({ ...this.#screen, footerHeight: normalizeFooterHeight(rows) });
    const previous = this.#screen.footerHeight;
    if (screen.footerHeight === previous) return Promise.resolve();
    this.#screen = screen;
    this.#geometry = screenGeometry(screen, this.#dimensions);
    return this.#outputIo.resizeFooter(screen, previous);
  }

  /** Append rows at the bottom of the area above the footer, scrolling older rows into scrollback. */
  writeAbove(rows: readonly string[]): Promise<void> {
    return this.#outputIo.writeAbove(rows);
  }

  /** Lay rows written above out again, keeping the scrollback while they are still on screen. */
  rewriteAbove(
    replaced: readonly string[] | null,
    rows: readonly string[],
    kept: number,
  ): Promise<void> {
    return this.#outputIo.rewriteAbove(replaced, rows, kept);
  }

  /** Where the split footer starts and what it leaves behind; set before the first write. */
  placeFooter(options: { readonly anchorCursor: boolean; readonly clearOnExit: boolean }): void {
    this.#outputIo.placeFooter(options);
  }

  /** Send a sequence that draws nothing, in order with the other writes. */
  report(sequence: Uint8Array): void {
    this.#outputIo.report(sequence);
  }

  /** Clear the screen and scrollback; the caller repaints the footer. */
  clearScrollback(): Promise<void> {
    return this.#outputIo.clearScrollback();
  }

  get jobControlCapability(): StdioJobControlCapability {
    if (!this.#jobControl) return "disabled";
    return this.#jobControlStop === null ? "restore-only" : "stop-and-restore";
  }

  get dimensions(): TerminalDimensions {
    return this.#dimensions;
  }

  /** Refresh the trusted viewport from the owning stream boundary. */
  refreshDimensions(): boolean {
    const dimensions = resizeDimensions(
      [],
      this.#output,
      this.#input,
      this.#resizeSource,
      this.#outputIsTTY,
      this.#inputIsTTY,
      this.#dimensions,
    );
    const changed = !sameDimensions(this.#dimensions, dimensions);
    this.#dimensions = dimensions;
    this.#geometry = screenGeometry(this.#screen, dimensions);
    this.#framing.consumeStartupResizeEvidence(this.#lifecycle.state);
    return changed;
  }

  open(plan: PlatformOpenPlan): NodeTerminalHandleOpenResult {
    return this.#lifecycle.open(plan);
  }

  read(): Promise<NodeTerminalHandleReadResult> {
    const read = (): Promise<NodeTerminalHandleReadResult> =>
      this.#framing.read(this.#lifecycle.state);
    return this.#framing.takeInBefore(read) ?? read();
  }

  keepInput(): void {
    this.#lifecycle.keepInput();
  }

  frameDrawn(): void {
    this.#framing.frameDrawn();
    this.#interruptWatch?.moved();
  }

  inputTaken(interruptWaits: boolean): void {
    this.#interruptWatch?.settle(interruptWaits || this.#framing.hasQueuedInput);
  }

  inputHandled(): void {
    this.#interruptWatch?.moved();
  }

  interruptWaiting(): boolean {
    return this.#framing.interruptWaiting;
  }

  waitingInput(): StdioWaitingInput {
    return this.#framing.waiting();
  }

  inputArrivalWatermark(): bigint {
    return this.#framing.inputArrivalWatermark;
  }

  close(
    plan: PlatformTeardownPlan,
  ): NodeTerminalHandleCloseResult | Promise<NodeTerminalHandleCloseResult> {
    return this.#lifecycle.close(plan);
  }

  enqueue(result: NodeTerminalHandleReadResult): void {
    this.#framing.enqueue(result, this.#lifecycle.state);
  }

  resolvePending(result: NodeTerminalHandleReadResult): void {
    this.#framing.resolvePending(result);
  }

  #onResize(arguments_: unknown[]): void {
    const dimensions = resizeDimensions(
      arguments_,
      this.#output,
      this.#input,
      this.#resizeSource,
      this.#outputIsTTY,
      this.#inputIsTTY,
      this.#dimensions,
    );
    if (sameDimensions(this.#dimensions, dimensions)) {
      // A resize and its reverse inside one turn leave the size unchanged, yet the terminal has
      // reflowed or cleared its screen: the signal alone, with no stream resize beside it, asks for a repaint.
      if (arguments_[0] === "SIGWINCH" && !this.#resizedThisTurn) {
        this.#framing.enqueue({ outcome: "resize", ...dimensions }, this.#lifecycle.state);
      }
      return;
    }
    this.#resizedThisTurn = true;
    queueMicrotask(() => {
      this.#resizedThisTurn = false;
    });
    this.#dimensions = dimensions;
    this.#geometry = screenGeometry(this.#screen, dimensions);
    this.#framing.enqueue({ outcome: "resize", ...dimensions }, this.#lifecycle.state);
  }
}

export function createStdioTerminalHandle(options: StdioTerminalOptions = {}): StdioTerminalHandle {
  return new StdioTerminalHandle(options);
}

export function createStdioTerminal(options: StdioTerminalOptions = {}): StdioTerminal {
  const handle = new StdioTerminalHandle(options);
  return Object.freeze({
    handle,
    modes: handle.modes,
    screenMode: handle.screenMode,
    get footerHeight(): number {
      return handle.footerHeight;
    },
    requestedFooterHeight: handle.requestedFooterHeight,
    externalOutputMode: handle.externalOutputMode,
    sink: handle.sink,
  });
}

export { createStdioWriter } from "./stdio-writer.ts";
