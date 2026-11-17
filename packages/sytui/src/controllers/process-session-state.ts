import { startTimer } from "../runtime/timers.ts";
import {
  ProcessSessionError,
  type ProcessSessionChild,
  type ProcessSessionCommand,
  type ProcessSessionErrorCode,
  type ProcessSessionExit,
  type ProcessSessionFailure,
  type ProcessSessionLimits,
  type ProcessSessionListener,
  type ProcessSessionOutputStream,
  type ProcessSessionScheduler,
  type ProcessSessionSnapshot,
  type ProcessSessionSpawner,
  type ProcessSessionState,
  type ProcessSessionStopReason,
  type ProcessSessionTimer,
} from "./process-session-types.ts";

export const MAX_PROCESS_SESSION_LISTENERS = 1_024;

interface ProcessSessionQueuedOutput {
  readonly generation: bigint;
  readonly stream: ProcessSessionOutputStream;
  readonly bytes: Uint8Array;
  offset: number;
}

export interface ProcessSessionEventSource {
  on(event: string, listener: ProcessSessionListener): unknown;
  removeListener(event: string, listener: ProcessSessionListener): unknown;
}

export interface ProcessSessionRegistration {
  readonly source: ProcessSessionEventSource;
  readonly event: string;
  readonly listener: ProcessSessionListener;
}

interface ProcessSessionDeferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
}

export interface ProcessSessionRuntime {
  readonly spawn: ProcessSessionSpawner;
  readonly limits: Readonly<ProcessSessionLimits>;
  readonly scheduler: ProcessSessionScheduler;
  readonly listeners: Set<(snapshot: ProcessSessionSnapshot) => void>;
  readonly registrations: ProcessSessionRegistration[];
  readonly abortSignal: AbortSignal | undefined;
  removeAbortListener: (() => void) | null;
  state: ProcessSessionState;
  generation: bigint;
  revision: bigint;
  command: ProcessSessionCommand | null;
  child: ProcessSessionChild | null;
  aborted: boolean;
  closeRequested: boolean;
  readersActive: boolean;
  backpressured: boolean;
  inputBackpressured: boolean;
  inputBytes: number;
  stdoutBytes: number;
  stderrBytes: number;
  queue: ProcessSessionQueuedOutput[];
  bufferedOutputBytes: number;
  stopReason: ProcessSessionStopReason | null;
  exit: ProcessSessionExit | null;
  error: ProcessSessionFailure | null;
  cleanupFailures: ProcessSessionFailure[];
  listenerFailure: ProcessSessionFailure | null;
  termination: ProcessSessionDeferred<ProcessSessionSnapshot> | null;
  stopOutcome: ProcessSessionSnapshot | null;
  stopDeadline: ProcessSessionDeferred<ProcessSessionSnapshot> | null;
  terminationToken: number;
  cancelTimer: ProcessSessionTimer | null;
  forceKillTimer: ProcessSessionTimer | null;
  stdinDrainRegistration: ProcessSessionRegistration | null;
  lifecycleTail: Promise<void>;
  closed: boolean;
}

export function createProcessSessionRuntime(
  spawn: ProcessSessionSpawner,
  limits: Readonly<ProcessSessionLimits>,
  scheduler: ProcessSessionScheduler | undefined,
  signal: AbortSignal | undefined,
): ProcessSessionRuntime {
  return {
    spawn,
    limits,
    scheduler: scheduler ?? defaultScheduler,
    listeners: new Set(),
    registrations: [],
    abortSignal: signal,
    removeAbortListener: null,
    state: "idle",
    generation: 0n,
    revision: 0n,
    command: null,
    child: null,
    aborted: false,
    closeRequested: false,
    readersActive: false,
    backpressured: false,
    inputBackpressured: false,
    inputBytes: 0,
    stdoutBytes: 0,
    stderrBytes: 0,
    queue: [],
    bufferedOutputBytes: 0,
    stopReason: null,
    exit: null,
    error: null,
    cleanupFailures: [],
    listenerFailure: null,
    termination: null,
    stopOutcome: null,
    stopDeadline: null,
    terminationToken: 0,
    cancelTimer: null,
    forceKillTimer: null,
    stdinDrainRegistration: null,
    lifecycleTail: Promise.resolve(),
    closed: false,
  };
}

export function processSessionError(
  code: ProcessSessionErrorCode,
  operation: string,
  message: string,
  cause?: unknown,
): ProcessSessionError {
  return new ProcessSessionError(code, operation, message, { cause });
}

const defaultScheduler: ProcessSessionScheduler = Object.freeze({
  schedule(callback: () => void, delayMs: number): ProcessSessionTimer {
    return startTimer(callback, delayMs);
  },
});
