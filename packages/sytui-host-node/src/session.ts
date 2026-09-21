import type {
  InputCompositionOptions,
  InputParserEvent,
  InputParserFeedOptions,
  InputParserFeedResult,
  InputParserLimits,
  InputParserSignal,
} from "./index.ts";
import type {
  ModeLeaseRequest,
  ModeLeaseManager,
  ModeLeaseToken,
  ModeRestoreReport,
  TerminalMode,
} from "./mode-lease.ts";
import { type SerializedWriter, type WriterSnapshot } from "./writer.ts";
import * as dispatch from "./session-dispatch.ts";
import * as lifecycle from "./session-lifecycle.ts";
import {
  type SessionCloseReport,
  type SessionOutput,
  type SessionOutputReceipt,
  type SessionRuntime,
  type TerminalSessionOptions,
  type TerminalSessionSnapshot,
  SessionRuntime as Runtime,
} from "./session-receipt.ts";

export type {
  SessionCloseReport,
  SessionOutput,
  SessionOutputReceipt,
  SessionParser,
  SessionRecoveryState,
  TerminalSessionOptions,
  TerminalSessionSnapshot,
  TerminalSessionState,
} from "./session-receipt.ts";
export { TerminalSessionError } from "./session-validation.ts";
export type { TerminalSessionErrorCode } from "./session-validation.ts";

export class TerminalSession {
  readonly #runtime: SessionRuntime;

  constructor(options: TerminalSessionOptions) {
    this.#runtime = new Runtime(options);
  }

  /** The writer owned by this session, used to validate assembled host roots. */
  get writer(): SerializedWriter {
    return this.#runtime.writer;
  }

  /** The mode manager shared by the terminal session and its host boundary. */
  get modes(): ModeLeaseManager {
    return this.#runtime.modes;
  }

  get snapshot(): TerminalSessionSnapshot {
    return this.#runtime.snapshot;
  }

  get pendingInputDeadlineAtMs(): number | null {
    return this.#runtime.pendingInputDeadlineAtMs;
  }

  get limits(): Readonly<Partial<Pick<InputParserLimits, "maxInputBytes" | "sequenceTimeoutMs">>> {
    return this.#runtime.limits;
  }

  /**
   * The parser's per-feed byte budget. Hosts use this to drain a large
   * terminal read in bounded chunks without asking the parser to retain the
   * entire read at once.
   */
  get inputChunkBytes(): number {
    return this.#runtime.inputChunkBytes;
  }

  advanceInput(atMs: number): readonly InputParserEvent[] {
    return dispatch.advanceInput(this.#runtime, atMs);
  }

  open(): Promise<TerminalSessionSnapshot> {
    return lifecycle.open(this.#runtime);
  }

  feedInput(
    input: Uint8Array | string,
    options: InputParserFeedOptions = {},
  ): InputParserFeedResult {
    return dispatch.feedInput(this.#runtime, input, options);
  }

  eof(atMs?: number): readonly InputParserEvent[] {
    return dispatch.eof(this.#runtime, atMs);
  }

  compositionEnd(text: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionEnd(
    text: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionEnd(
    text: string,
    cursorOrOptions?: number | Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[] {
    return dispatch.compositionEnd(this.#runtime, text, cursorOrOptions, atMs);
  }

  compositionStart(preedit?: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionStart(
    preedit?: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionStart(
    preedit = "",
    cursorOrOptions: number | Readonly<InputCompositionOptions> = {},
    atMs?: number,
  ): readonly InputParserEvent[] {
    return dispatch.compositionStart(this.#runtime, preedit, cursorOrOptions, atMs);
  }

  compositionUpdate(preedit: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionUpdate(
    preedit: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionUpdate(
    preedit: string,
    cursorOrOptions: number | Readonly<InputCompositionOptions> = {},
    atMs?: number,
  ): readonly InputParserEvent[] {
    return dispatch.compositionUpdate(this.#runtime, preedit, cursorOrOptions, atMs);
  }

  compositionCancel(atMs?: number): readonly InputParserEvent[] {
    return dispatch.compositionCancel(this.#runtime, atMs);
  }

  resize(columns: number, rows: number, atMs?: number): readonly InputParserEvent[] {
    return dispatch.resize(this.#runtime, columns, rows, atMs);
  }

  signal(signal: InputParserSignal, atMs?: number): readonly InputParserEvent[] {
    return dispatch.signal(this.#runtime, signal, atMs);
  }

  beginRoute(
    routeGeneration: string,
    options: Readonly<{ readonly atMs?: number }> = {},
  ): readonly InputParserEvent[] {
    return dispatch.beginRoute(this.#runtime, routeGeneration, options);
  }

  async acquireMode(
    mode: TerminalMode,
    request: Readonly<Partial<ModeLeaseRequest>> = {},
  ): Promise<ModeLeaseToken> {
    return lifecycle.acquireMode(this.#runtime, mode, request);
  }

  async send(output: SessionOutput): Promise<SessionOutputReceipt> {
    return dispatch.send(this.#runtime, output);
  }

  async flushWriter(): Promise<WriterSnapshot> {
    return dispatch.flushWriter(this.#runtime);
  }

  async suspend(): Promise<ModeRestoreReport> {
    return lifecycle.suspend(this.#runtime);
  }

  /**
   * Transition to the suspended state without yielding to the event loop.
   *
   * Job-control signal handlers use this narrow path after the physical mode
   * manager has restored the terminal. Keeping the session and writer state in
   * lockstep prevents a repaint from submitting output between SIGTSTP and the
   * process stop.
   */
  suspendSync(): ModeRestoreReport {
    return lifecycle.suspendSync(this.#runtime);
  }

  async resume(): Promise<ModeRestoreReport> {
    return lifecycle.resume(this.#runtime);
  }

  /** Re-enable a suspended session without yielding to the event loop. */
  resumeSync(): ModeRestoreReport {
    return lifecycle.resumeSync(this.#runtime);
  }

  async detach(): Promise<ModeRestoreReport> {
    return this.suspend();
  }

  async reattach(): Promise<ModeRestoreReport> {
    return this.resume();
  }

  async fail(cause: unknown): Promise<SessionCloseReport> {
    return lifecycle.fail(this.#runtime, cause);
  }

  close(): Promise<SessionCloseReport> {
    return lifecycle.close(this.#runtime);
  }
}
