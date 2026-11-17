import { observeRejection } from "../runtime/promise-observation.ts";
import {
  ProcessSessionError,
  type ProcessSessionCommand,
  type ProcessSessionLimits,
  type ProcessSessionOptions,
  type ProcessSessionOutputChunk,
  type ProcessSessionSnapshot,
  type ProcessSessionWriteReceipt,
} from "./process-session-types.ts";
import {
  cancelProcessSession,
  closeProcessSession,
  drainProcessSessionOutput,
  endProcessSessionInput,
  restartProcessSession,
  startProcessSession,
  stopProcessSession,
  waitForProcessSessionExit,
  writeProcessSession,
} from "./process-session-command.ts";
import {
  createProcessSessionRuntime,
  type ProcessSessionRuntime,
} from "./process-session-state.ts";
import {
  createProcessSessionSnapshot,
  subscribeProcessSession,
} from "./process-session-snapshot.ts";
import { normalizeLimits } from "./process-session-validation.ts";

export { DEFAULT_PROCESS_SESSION_LIMITS, ProcessSessionError } from "./process-session-types.ts";
export type {
  ProcessSessionChild,
  ProcessSessionCommand,
  ProcessSessionErrorCode,
  ProcessSessionExit,
  ProcessSessionFailure,
  ProcessSessionListener,
  ProcessSessionLimits,
  ProcessSessionOptions,
  ProcessSessionOutputChunk,
  ProcessSessionOutputStream,
  ProcessSessionReadable,
  ProcessSessionScheduler,
  ProcessSessionSignal,
  ProcessSessionSnapshot,
  ProcessSessionSpawner,
  ProcessSessionState,
  ProcessSessionStopReason,
  ProcessSessionTimer,
  ProcessSessionWritable,
  ProcessSessionWriteReceipt,
  ProcessSessionWriteStatus,
} from "./process-session-types.ts";

/**
 * Owns one bounded child-process lifecycle without selecting or authorizing
 * commands. Output is retained until the caller drains it; when that bounded
 * queue fills, both readers pause. Closing destroys the readers before it
 * settles for ordinary termination, so terminal restoration never waits for a
 * consumer. If the child misses the cleanup deadline, close settles failed
 * with `cleanupPending: true` and retains child ownership until a later
 * `exit`/`close` event completes cleanup.
 */
export class ProcessSession {
  readonly #runtime: ProcessSessionRuntime;

  constructor(options: ProcessSessionOptions) {
    if (typeof options.spawn !== "function") {
      throw new ProcessSessionError(
        "invalid-command",
        "process-session.create",
        "a caller-owned process spawner is required",
      );
    }
    this.#runtime = createProcessSessionRuntime(
      options.spawn,
      normalizeLimits(options.limits ?? {}),
      options.scheduler,
      options.signal,
    );
    const abortSignal = this.#runtime.abortSignal;
    if (abortSignal !== undefined) {
      const onAbort = (): void => {
        this.#runtime.aborted = true;
        if (this.#runtime.state === "starting" || this.#runtime.state === "running") {
          // Cancellation failures are recorded in the session snapshot by the stop path.
          observeRejection(this.cancel());
        }
      };
      abortSignal.addEventListener("abort", onAbort, { once: true });
      this.#runtime.removeAbortListener = (): void => {
        abortSignal.removeEventListener("abort", onAbort);
      };
      if (abortSignal.aborted) onAbort();
    }
  }

  get limits(): Readonly<ProcessSessionLimits> {
    return this.#runtime.limits;
  }

  get snapshot(): ProcessSessionSnapshot {
    return createProcessSessionSnapshot(this.#runtime);
  }

  subscribe(listener: (snapshot: ProcessSessionSnapshot) => void): () => void {
    return subscribeProcessSession(this.#runtime, listener);
  }

  start(command: ProcessSessionCommand): Promise<ProcessSessionSnapshot> {
    return startProcessSession(this.#runtime, command);
  }

  restart(command?: ProcessSessionCommand): Promise<ProcessSessionSnapshot> {
    return restartProcessSession(this.#runtime, command);
  }

  cancel(): Promise<ProcessSessionSnapshot> {
    return cancelProcessSession(this.#runtime);
  }

  stop(): Promise<ProcessSessionSnapshot> {
    return stopProcessSession(this.#runtime);
  }

  close(): Promise<ProcessSessionSnapshot> {
    return closeProcessSession(this.#runtime);
  }

  waitForExit(): Promise<ProcessSessionSnapshot> {
    return waitForProcessSessionExit(this.#runtime);
  }

  write(input: Uint8Array | string): ProcessSessionWriteReceipt {
    return writeProcessSession(this.#runtime, input);
  }

  endInput(): void {
    endProcessSessionInput(this.#runtime);
  }

  drainOutput(
    maxBytes = this.#runtime.limits.maxBufferedOutputBytes,
  ): readonly ProcessSessionOutputChunk[] {
    return drainProcessSessionOutput(this.#runtime, maxBytes);
  }
}

export { ProcessSession as ProcessSessionController };
export type ProcessSessionControllerOptions = ProcessSessionOptions;

export function createProcessSession(options: ProcessSessionOptions): ProcessSession {
  return new ProcessSession(options);
}
