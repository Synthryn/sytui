import type { Environment } from "./env/env.ts";
import type { TerminalFocus } from "./runtime/terminal-focus.ts";
import type { SelectionInputDecision } from "./selection-paint.ts";
import type {
  NativeOutputProfile,
  NativeSessionHandle,
  NativeOutputWatermark,
  NodeHostWriteReceipt,
} from "./host/index.ts";
import type { StyleEnvironment } from "./core/style-types.ts";
import type { NativeFacadeBridgeOptions } from "./native-facade-options.ts";
import type { SytuiTerminalReplies } from "./react/index.ts";
import { NativeFacadeCapabilities } from "./native-facade-capabilities.ts";
import { NativeFacadeOperations } from "./native-facade-operations.ts";
import { NativeFacadeRuntime } from "./native-facade-construction.ts";
import { attachNativeFacade } from "./native-facade-lifecycle.ts";

/**
 * Mirrors a public source into a native session: the terminal host keeps input, resize, signals
 * and teardown; the native session owns input parsing, terminal modes and frame output.
 */
export class NativeFacadeBridge<State> {
  readonly #runtime: NativeFacadeRuntime<State>;
  readonly #capabilities: NativeFacadeCapabilities<State>;
  readonly #operations: NativeFacadeOperations<State>;

  constructor(options: NativeFacadeBridgeOptions<State>) {
    this.#runtime = new NativeFacadeRuntime(options);
    this.#capabilities = new NativeFacadeCapabilities(this.#runtime, this);
    this.#operations = new NativeFacadeOperations(this.#runtime, this.#capabilities, this);
  }

  get started(): boolean {
    return this.#runtime.started;
  }

  get disposed(): boolean {
    return this.#runtime.disposed;
  }

  get lastError(): unknown {
    return this.#runtime.lastError;
  }

  get terminalFocus(): TerminalFocus {
    return this.#runtime.source.direct.terminalFocus;
  }

  get variables(): Environment | undefined {
    return this.#runtime.variables;
  }

  get session(): NativeSessionHandle | null {
    return this.#runtime.session;
  }

  setStyleEnvironment(styleEnvironment: StyleEnvironment): void {
    this.#capabilities.setStyleEnvironment(styleEnvironment);
  }

  setOutputProfile(profile: NativeOutputProfile): void {
    this.#capabilities.setOutputProfile(profile);
  }

  prepare(): void {
    this.#capabilities.prepare();
  }

  terminalAnswered(replies: SytuiTerminalReplies | null): void {
    this.#capabilities.terminalAnswered(replies);
  }

  hostClosed(): void {
    this.#capabilities.hostClosed();
  }

  waitForFailure(): Promise<never> {
    return this.#capabilities.waitForFailure();
  }

  async start(): Promise<void> {
    return this.#operations.start();
  }

  async flush(): Promise<void> {
    return this.#operations.flush();
  }

  async whenIdle(): Promise<void> {
    return this.#operations.whenIdle();
  }

  requestSelectionPaint(decision: SelectionInputDecision): void {
    this.#operations.selectionPaint.request(decision);
  }

  writeSelectionPaint(
    bytes: Uint8Array,
    watermark: NativeOutputWatermark | undefined,
  ): Promise<NodeHostWriteReceipt> | null {
    return this.#operations.selectionPaint.output(bytes, watermark);
  }

  completeSelectionPaint(watermark: NativeOutputWatermark): boolean {
    return this.#operations.selectionPaint.outputComplete(watermark);
  }

  forceNativeFullFrameAfterNextRoot(): void {
    this.#operations.forceNativeFullFrameAfterNextRoot();
  }

  repaint(): void {
    this.#operations.repaint();
  }

  setMouseReporting(reporting: boolean): void {
    this.#operations.setMouseReporting(reporting);
  }

  resize(columns: number, rows: number): void {
    this.#operations.resize(columns, rows);
  }

  get startGivenUp(): Promise<void> {
    return this.#operations.startGivenUp;
  }

  /** Waits for a start that a close has overtaken, or gives it up on a stopped terminal. */
  joinStart(started: Promise<void>): Promise<void> {
    return this.#operations.joinStart(started);
  }

  async dispose(): Promise<void> {
    return this.#operations.dispose();
  }
}

export function createNativeFacadeBridge<State>(
  options: NativeFacadeBridgeOptions<State>,
): NativeFacadeBridge<State> {
  return new NativeFacadeBridge(options);
}

export { attachNativeFacade };
export type { FinishOutput } from "./native-facade-lifecycle.ts";

export type { NativeFacadeBridgeOptions };
export { trackNativeRoot } from "./native-root-tracker.ts";
