import type {
  InputCompositionOptions,
  InputParserEvent,
  InputParserFeedOptions,
  InputParserFeedResult,
  InputParserLimits,
  InputParserSignal,
} from "./index.ts";
import {
  ModeLeaseManager,
  type ModeLeaseToken,
  type ModeLeaseSnapshot,
  type ModeRestoreReport,
  type ModeSurfaceKind,
  type TerminalMode,
} from "./mode-lease.ts";
import { type SerializedWriter, type WriterReceipt, type WriterSnapshot } from "./writer.ts";
import * as sessionScreen from "./session-screen.ts";
import {
  validateRouteGeneration,
  validateSurfaceId,
  type TerminalSessionError,
} from "./session-validation.ts";

export type TerminalSessionState =
  | "new"
  | "opening"
  | "active"
  | "suspended"
  | "desynchronized"
  | "recovering"
  | "failed"
  | "closing"
  | "closed";

export type SessionRecoveryState = "full-frame-required" | "none";

export interface SessionParser {
  readonly limits?: Readonly<Pick<InputParserLimits, "maxInputBytes" | "sequenceTimeoutMs">>;
  readonly pendingDeadlineAtMs?: number | null;
  advance?(atMs: number): readonly InputParserEvent[];
  compositionStart?(preedit?: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionStart?(
    preedit?: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionUpdate?(preedit: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionUpdate?(
    preedit: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionEnd?(text: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionEnd?(
    text: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionCancel?(atMs?: number): readonly InputParserEvent[];
  feed(input: Uint8Array | string, options?: InputParserFeedOptions): InputParserFeedResult;
  eof(atMs?: number): readonly InputParserEvent[];
  resize(columns: number, rows: number, atMs?: number): readonly InputParserEvent[];
  signal(signal: InputParserSignal, atMs?: number): readonly InputParserEvent[];
  beginRoute(
    routeGeneration: string,
    options?: Readonly<{ readonly atMs?: number }>,
  ): readonly InputParserEvent[];
  reset(): void;
}

export interface TerminalSessionOptions extends sessionScreen.SessionScreenOptionsInput {
  readonly parser: SessionParser;
  readonly writer: SerializedWriter;
  readonly modes?: ModeLeaseManager;
  readonly surfaceId?: string;
  readonly surfaceKind?: ModeSurfaceKind;
  readonly initialModes?: readonly TerminalMode[];
  readonly routeGeneration?: string;
}

export interface SessionOutput {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly bytes: Uint8Array;
  readonly routeGeneration?: string;
  readonly completeFrame: boolean;
  readonly recoveryBytes?: Uint8Array;
}

export interface SessionOutputReceipt {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly outcome: WriterReceipt["outcome"];
  readonly acceptedByteOffset: number;
  readonly baselineFrameId: string | null;
  readonly recoveryState: SessionRecoveryState;
  readonly state: TerminalSessionState;
  readonly writer: WriterReceipt;
}

export interface SessionCloseReport {
  readonly state: "closed";
  readonly modeReport: ModeRestoreReport;
  readonly writer: WriterSnapshot;
  readonly errors: readonly TerminalSessionError[];
}

export interface TerminalSessionSnapshot extends sessionScreen.SessionScreenSnapshot {
  readonly state: TerminalSessionState;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  readonly routeGeneration: string;
  readonly baselineFrameId: string | null;
  readonly recoveryState: SessionRecoveryState;
  readonly mode: ModeLeaseSnapshot;
  readonly writer: WriterSnapshot;
}

export class SessionRuntime {
  readonly parser: SessionParser;
  readonly writer: SerializedWriter;
  readonly modes: ModeLeaseManager;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  readonly initialModes: readonly TerminalMode[];
  readonly routeGeneration: { value: string };
  readonly modeTokens: ModeLeaseToken[] = [];
  readonly screen: sessionScreen.SessionScreenState;
  state: TerminalSessionState = "new";
  recoveryState: SessionRecoveryState = "full-frame-required";
  baselineFrameId: string | null = null;
  lifecycleGeneration = 0;
  closeReport: SessionCloseReport | null = null;
  closeOperation: Promise<SessionCloseReport> | null = null;
  openOperation: Promise<TerminalSessionSnapshot> | null = null;
  #lifecycleTail: Promise<void> = Promise.resolve();

  constructor(options: TerminalSessionOptions) {
    this.parser = options.parser;
    this.writer = options.writer;
    this.modes = options.modes ?? new ModeLeaseManager();
    this.surfaceId = validateSurfaceId(options.surfaceId ?? "session");
    this.surfaceKind = options.surfaceKind ?? "fullscreen";
    this.initialModes = Object.freeze([...(options.initialModes ?? [])]);
    const screen = sessionScreen.createSessionScreenFromOptions(options);
    this.screen = screen;
    sessionScreen.assertInitialScreenMode(this.screen.options, this.initialModes);
    this.routeGeneration = { value: validateRouteGeneration(options.routeGeneration ?? "0") };
  }

  get snapshot(): TerminalSessionSnapshot {
    return Object.freeze({
      state: this.state,
      surfaceId: this.surfaceId,
      surfaceKind: this.surfaceKind,
      routeGeneration: this.routeGeneration.value,
      baselineFrameId: this.baselineFrameId,
      recoveryState: this.recoveryState,
      mode: this.modes.snapshot,
      writer: this.writer.snapshot,
      ...sessionScreen.sessionScreenSnapshot(this.screen.options, this.screen.geometry),
    });
  }

  get pendingInputDeadlineAtMs(): number | null {
    return this.parser.pendingDeadlineAtMs ?? null;
  }

  get limits(): Readonly<Partial<Pick<InputParserLimits, "maxInputBytes" | "sequenceTimeoutMs">>> {
    return this.parser.limits ?? {};
  }

  get inputChunkBytes(): number {
    const configured = this.parser.limits?.maxInputBytes;
    if (configured === undefined || !Number.isSafeInteger(configured) || configured <= 0) {
      return 65_536;
    }
    return configured;
  }

  invalidateBaseline(): void {
    this.lifecycleGeneration += 1;
    this.baselineFrameId = null;
    this.recoveryState = "full-frame-required";
  }

  enqueueLifecycle<Value>(operation: () => Value | PromiseLike<Value>): Promise<Value> {
    const run = this.#lifecycleTail.then(operation, operation);
    this.#lifecycleTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export function createSessionOutputReceipt(
  runtime: SessionRuntime,
  output: SessionOutput,
  writer: WriterReceipt,
): SessionOutputReceipt {
  return Object.freeze({
    transactionId: output.transactionId,
    targetFrameId: output.targetFrameId,
    outcome: writer.outcome,
    acceptedByteOffset: writer.acceptedByteOffset,
    baselineFrameId: runtime.baselineFrameId,
    recoveryState: runtime.recoveryState,
    state: runtime.state,
    writer,
  });
}
