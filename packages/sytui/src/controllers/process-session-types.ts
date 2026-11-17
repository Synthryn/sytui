const MAX_PROCESS_SESSION_INPUT_BYTES = 16 * 1024 * 1024;

export const DEFAULT_PROCESS_SESSION_LIMITS: Readonly<ProcessSessionLimits> = Object.freeze({
  maxBufferedOutputBytes: 64 * 1024,
  maxInputBytes: MAX_PROCESS_SESSION_INPUT_BYTES,
  maxOutputBytes: 4 * 1024 * 1024,
  cancelGraceMs: 250,
  forceKillMs: 250,
});

export type ProcessSessionState =
  | "idle"
  | "starting"
  | "running"
  | "stopping"
  | "exited"
  | "failed"
  | "closed";

export type ProcessSessionOutputStream = "stdout" | "stderr";
export type ProcessSessionStopReason = "cancelled" | "close" | "failed" | "restart";
export type ProcessSessionSignal = "SIGTERM" | "SIGKILL";

export interface ProcessSessionCommand {
  /** The executable is resolved by the caller-owned process boundary. */
  readonly executable: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
}

export interface ProcessSessionLimits {
  /** Hard aggregate output limit for one process generation. */
  readonly maxOutputBytes: number;
  /** Maximum unread output retained by the session. */
  readonly maxBufferedOutputBytes: number;
  /** Hard input limit for one process generation. */
  readonly maxInputBytes: number;
  /** Grace interval before SIGKILL is requested. */
  readonly cancelGraceMs: number;
  /** Bounded wait after SIGKILL before cleanup is finalized. */
  readonly forceKillMs: number;
}

export interface ProcessSessionReadable {
  on(event: string, listener: ProcessSessionListener): unknown;
  removeListener(event: string, listener: ProcessSessionListener): unknown;
  pause?(): unknown;
  resume?(): unknown;
  destroy?(): unknown;
}

export interface ProcessSessionWritable {
  write(chunk: Uint8Array): boolean;
  on(event: string, listener: ProcessSessionListener): unknown;
  removeListener(event: string, listener: ProcessSessionListener): unknown;
  end?(): unknown;
  destroy?(): unknown;
}

export interface ProcessSessionChild {
  readonly stdin?: ProcessSessionWritable | null;
  readonly stdout?: ProcessSessionReadable | null;
  readonly stderr?: ProcessSessionReadable | null;
  on(event: string, listener: ProcessSessionListener): unknown;
  removeListener(event: string, listener: ProcessSessionListener): unknown;
  kill(signal?: ProcessSessionSignal): boolean;
}

export type ProcessSessionListener = (...arguments_: readonly unknown[]) => void;

/**
 * The host supplies an already-authorized, direct process launcher. This
 * boundary intentionally has no shell or command policy of its own.
 */
export type ProcessSessionSpawner = (command: ProcessSessionCommand) => ProcessSessionChild;

export interface ProcessSessionTimer {
  cancel(): void;
}

export interface ProcessSessionScheduler {
  schedule(callback: () => void, delayMs: number): ProcessSessionTimer;
}

export interface ProcessSessionOptions {
  readonly spawn: ProcessSessionSpawner;
  readonly limits?: Readonly<Partial<ProcessSessionLimits>>;
  readonly scheduler?: ProcessSessionScheduler;
  readonly signal?: AbortSignal;
}

export interface ProcessSessionExit {
  readonly code: number | null;
  readonly signal: string | null;
}

export interface ProcessSessionFailure {
  readonly code: ProcessSessionErrorCode;
  readonly operation: string;
}

export type ProcessSessionErrorCode =
  | "invalid-state"
  | "invalid-command"
  | "aborted"
  | "input-limit"
  | "input-backpressure"
  | "output-limit"
  | "buffer-limit"
  | "spawn-failure"
  | "process-failure"
  | "cleanup-failure"
  | "cleanup-timeout"
  | "listener-failure";

export class ProcessSessionError extends Error {
  readonly code: ProcessSessionErrorCode;
  readonly operation: string;

  constructor(
    code: ProcessSessionErrorCode,
    operation: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`${code}: ${message}`, options);
    this.name = "ProcessSessionError";
    this.code = code;
    this.operation = operation;
  }
}

export interface ProcessSessionOutputChunk {
  readonly generation: bigint;
  readonly stream: ProcessSessionOutputStream;
  readonly bytes: Uint8Array;
}

export interface ProcessSessionSnapshot {
  readonly kind: "process-session";
  readonly revision: bigint;
  readonly state: ProcessSessionState;
  readonly generation: bigint;
  readonly command: ProcessSessionCommand | null;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly outputBytes: number;
  readonly bufferedOutputBytes: number;
  readonly backpressured: boolean;
  readonly inputBytes: number;
  readonly inputBackpressured: boolean;
  readonly readersActive: boolean;
  readonly childActive: boolean;
  readonly cleanupPending: boolean;
  readonly aborted: boolean;
  readonly stopReason: ProcessSessionStopReason | null;
  readonly exit: ProcessSessionExit | null;
  readonly error: ProcessSessionFailure | null;
  readonly cleanupFailures: readonly ProcessSessionFailure[];
  readonly listenerFailure: ProcessSessionFailure | null;
}

export type ProcessSessionWriteStatus = "accepted" | "blocked";

export interface ProcessSessionWriteReceipt {
  readonly status: ProcessSessionWriteStatus;
  readonly bytes: number;
  readonly snapshot: ProcessSessionSnapshot;
}
