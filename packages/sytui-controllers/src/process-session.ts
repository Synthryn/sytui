import {
  ProcessSessionError,
  type ProcessSessionChild,
  type ProcessSessionCommand,
  type ProcessSessionErrorCode,
  type ProcessSessionExit,
  type ProcessSessionFailure,
  type ProcessSessionListener,
  type ProcessSessionLimits,
  type ProcessSessionOptions,
  type ProcessSessionOutputChunk,
  type ProcessSessionOutputStream,
  type ProcessSessionReadable,
  type ProcessSessionScheduler,
  type ProcessSessionSnapshot,
  type ProcessSessionSpawner,
  type ProcessSessionState,
  type ProcessSessionStopReason,
  type ProcessSessionTimer,
  type ProcessSessionWriteReceipt,
} from "./process-session-types.ts";
import {
  copyInput,
  deferred,
  failureRecord,
  isProcessChild,
  normalizeCommand,
  normalizeExit,
  normalizeLimits,
} from "./process-session-validation.ts";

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

const MAX_PROCESS_SESSION_LISTENERS = 1_024;
interface ProcessSessionQueuedOutput {
  readonly generation: bigint;
  readonly stream: ProcessSessionOutputStream;
  readonly bytes: Uint8Array;
  offset: number;
}

interface ProcessSessionRegistration {
  readonly source: {
    removeListener(event: string, listener: ProcessSessionListener): unknown;
  };
  readonly event: string;
  readonly listener: ProcessSessionListener;
}

const defaultScheduler: ProcessSessionScheduler = Object.freeze({
  schedule(callback: () => void, delayMs: number): ProcessSessionTimer {
    const handle = setTimeout(callback, delayMs);
    return { cancel: (): void => clearTimeout(handle) };
  },
});

/**
 * Owns one bounded child-process lifecycle without selecting or authorizing
 * commands. Output is retained until the caller drains it; when that bounded
 * queue fills, both readers pause. Closing destroys the readers before it
 * waits for the child, so terminal restoration never waits for a consumer.
 */
export class ProcessSession {
  readonly #spawn: ProcessSessionSpawner;
  readonly #limits: Readonly<ProcessSessionLimits>;
  readonly #scheduler: ProcessSessionScheduler;
  readonly #listeners = new Set<(snapshot: ProcessSessionSnapshot) => void>();
  readonly #registrations: ProcessSessionRegistration[] = [];
  readonly #abortSignal: AbortSignal | undefined;
  #removeAbortListener: (() => void) | null = null;
  #state: ProcessSessionState = "idle";
  #generation = 0n;
  #revision = 0n;
  #command: ProcessSessionCommand | null = null;
  #child: ProcessSessionChild | null = null;
  #readersActive = false;
  #backpressured = false;
  #inputBackpressured = false;
  #inputBytes = 0;
  #stdoutBytes = 0;
  #stderrBytes = 0;
  #queue: ProcessSessionQueuedOutput[] = [];
  #bufferedOutputBytes = 0;
  #stopReason: ProcessSessionStopReason | null = null;
  #exit: ProcessSessionExit | null = null;
  #error: ProcessSessionFailure | null = null;
  #listenerFailure: ProcessSessionFailure | null = null;
  #termination: ReturnType<typeof deferred<ProcessSessionSnapshot>> | null = null;
  #terminationToken = 0;
  #cancelTimer: ProcessSessionTimer | null = null;
  #forceKillTimer: ProcessSessionTimer | null = null;
  #lifecycleTail: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(options: ProcessSessionOptions) {
    if (typeof options.spawn !== "function") {
      throw new ProcessSessionError(
        "invalid-command",
        "process-session.create",
        "a caller-owned process spawner is required",
      );
    }
    this.#spawn = options.spawn;
    this.#limits = normalizeLimits(options.limits ?? {});
    this.#scheduler = options.scheduler ?? defaultScheduler;
    this.#abortSignal = options.signal;
    if (this.#abortSignal !== undefined) {
      const onAbort = (): void => {
        if (this.#state === "starting" || this.#state === "running") void this.cancel();
      };
      this.#abortSignal.addEventListener("abort", onAbort, { once: true });
      this.#removeAbortListener = (): void => {
        this.#abortSignal?.removeEventListener("abort", onAbort);
      };
      if (this.#abortSignal.aborted) onAbort();
    }
  }

  get limits(): Readonly<ProcessSessionLimits> {
    return this.#limits;
  }

  get snapshot(): ProcessSessionSnapshot {
    return Object.freeze({
      kind: "process-session" as const,
      revision: this.#revision,
      state: this.#state,
      generation: this.#generation,
      command: this.#command,
      stdoutBytes: this.#stdoutBytes,
      stderrBytes: this.#stderrBytes,
      outputBytes: this.#stdoutBytes + this.#stderrBytes,
      bufferedOutputBytes: this.#bufferedOutputBytes,
      backpressured: this.#backpressured,
      inputBytes: this.#inputBytes,
      inputBackpressured: this.#inputBackpressured,
      readersActive: this.#readersActive,
      childActive: this.#child !== null,
      stopReason: this.#stopReason,
      exit: this.#exit,
      error: this.#error,
      listenerFailure: this.#listenerFailure,
    });
  }

  subscribe(listener: (snapshot: ProcessSessionSnapshot) => void): () => void {
    if (typeof listener !== "function") {
      throw new ProcessSessionError(
        "invalid-state",
        "process-session.subscribe",
        "a snapshot listener is required",
      );
    }
    if (this.#listeners.size >= MAX_PROCESS_SESSION_LISTENERS) {
      throw new ProcessSessionError(
        "invalid-state",
        "process-session.subscribe",
        "snapshot listener capacity exceeded",
      );
    }
    this.#listeners.add(listener);
    let subscribed = true;
    return (): void => {
      if (!subscribed) return;
      subscribed = false;
      this.#listeners.delete(listener);
    };
  }

  start(command: ProcessSessionCommand): Promise<ProcessSessionSnapshot> {
    const normalized = normalizeCommand(command);
    if (normalized === null) {
      return Promise.reject(
        this.error("invalid-command", "process-session.start", "a command is required"),
      );
    }
    return this.enqueueLifecycle(async () => {
      this.assertStartable("process-session.start");
      return this.launch(normalized);
    });
  }

  restart(command?: ProcessSessionCommand): Promise<ProcessSessionSnapshot> {
    const requested = command === undefined ? this.#command : normalizeCommand(command);
    return this.enqueueLifecycle(async () => {
      if (this.#closed) {
        throw this.error("invalid-state", "process-session.restart", "the session is closed");
      }
      if (requested === null) {
        throw this.error(
          "invalid-command",
          "process-session.restart",
          "a previous or new command is required",
        );
      }
      if (this.#child !== null) await this.stopCurrent("restart");
      return this.launch(requested);
    });
  }

  cancel(): Promise<ProcessSessionSnapshot> {
    return this.enqueueLifecycle(async () => {
      if (this.#child === null) return this.snapshot;
      await this.stopCurrent("cancelled");
      return this.snapshot;
    });
  }

  stop(): Promise<ProcessSessionSnapshot> {
    return this.cancel();
  }

  close(): Promise<ProcessSessionSnapshot> {
    return this.enqueueLifecycle(async () => {
      if (this.#closed) return this.snapshot;
      this.#closed = true;
      if (this.#child !== null) await this.stopCurrent("close");
      this.#state = "closed";
      this.#removeAbortListener?.();
      this.#removeAbortListener = null;
      this.#publish();
      return this.snapshot;
    });
  }

  waitForExit(): Promise<ProcessSessionSnapshot> {
    if (this.#child === null || this.#termination === null) return Promise.resolve(this.snapshot);
    return this.#termination.promise;
  }

  write(input: Uint8Array | string): ProcessSessionWriteReceipt {
    if (this.#state !== "running" || this.#child === null) {
      throw this.error(
        "invalid-state",
        "process-session.write",
        "a running process session is required",
      );
    }
    if (this.#inputBackpressured) {
      throw this.error(
        "input-backpressure",
        "process-session.write",
        "wait for the child stdin drain event",
      );
    }
    const bytes = copyInput(input, "process-session.write");
    if (this.#inputBytes + bytes.byteLength > this.#limits.maxInputBytes) {
      const error = this.error(
        "input-limit",
        "process-session.write",
        "the input limit was exceeded",
      );
      this.requestFailure(error, "process-session.write");
      throw error;
    }
    const stdin = this.#child.stdin;
    if (stdin === null || stdin === undefined) {
      throw this.error(
        "invalid-state",
        "process-session.write",
        "the process does not expose stdin",
      );
    }
    let accepted: boolean;
    try {
      accepted = stdin.write(bytes);
    } catch {
      const error = this.error(
        "process-failure",
        "process-session.write",
        "child stdin rejected input",
      );
      this.requestFailure(error, "process-session.write");
      throw error;
    }
    this.#inputBytes += bytes.byteLength;
    if (!accepted) {
      this.#inputBackpressured = true;
      this.register(stdin, "drain", () => this.inputDrained());
    }
    this.#publish();
    return Object.freeze({
      status: accepted ? "accepted" : "blocked",
      bytes: bytes.byteLength,
      snapshot: this.snapshot,
    });
  }

  endInput(): void {
    const stdin = this.#child?.stdin;
    if (stdin === null || stdin === undefined) return;
    try {
      stdin.end?.();
    } catch {
      this.requestFailure(
        this.error("process-failure", "process-session.end-input", "child stdin close failed"),
        "process-session.end-input",
      );
    }
  }

  drainOutput(
    maxBytes = this.#limits.maxBufferedOutputBytes,
  ): readonly ProcessSessionOutputChunk[] {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw this.error(
        "invalid-state",
        "process-session.drain-output",
        "a positive output drain limit is required",
      );
    }
    const drained: ProcessSessionOutputChunk[] = [];
    let remaining = maxBytes;
    while (remaining > 0) {
      const queued = this.#queue[0];
      if (queued === undefined) break;
      const available = queued.bytes.byteLength - queued.offset;
      const take = Math.min(available, remaining);
      const bytes = queued.bytes.slice(queued.offset, queued.offset + take);
      queued.offset += take;
      remaining -= take;
      this.#bufferedOutputBytes -= take;
      drained.push(
        Object.freeze({
          generation: queued.generation,
          stream: queued.stream,
          bytes,
        }),
      );
      if (queued.offset === queued.bytes.byteLength) this.#queue.shift();
    }
    if (drained.length === 0) return Object.freeze([]);
    if (this.#backpressured && this.#bufferedOutputBytes <= this.resumeWatermark()) {
      this.setBackpressured(false);
    }
    this.#publish();
    return Object.freeze(drained);
  }

  private enqueueLifecycle<Value>(operation: () => Promise<Value>): Promise<Value> {
    const result = this.#lifecycleTail.then(operation, operation);
    this.#lifecycleTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private assertStartable(operation: string): void {
    if (this.#closed) throw this.error("invalid-state", operation, "the session is closed");
    if (this.#state !== "idle") {
      throw this.error("invalid-state", operation, "an idle session is required");
    }
  }

  private async launch(command: ProcessSessionCommand): Promise<ProcessSessionSnapshot> {
    this.#generation += 1n;
    this.#command = command;
    this.#state = "starting";
    this.#stdoutBytes = 0;
    this.#stderrBytes = 0;
    this.#inputBytes = 0;
    this.#inputBackpressured = false;
    this.#bufferedOutputBytes = 0;
    this.#queue = [];
    this.#backpressured = false;
    this.#stopReason = null;
    this.#exit = null;
    this.#error = null;
    this.#termination = deferred<ProcessSessionSnapshot>();
    this.#terminationToken += 1;
    const token = this.#terminationToken;
    this.#publish();
    let child: ProcessSessionChild;
    try {
      const candidate: unknown = this.#spawn(command);
      if (!isProcessChild(candidate)) throw new Error("invalid process boundary");
      child = candidate;
    } catch {
      const error = this.error(
        "spawn-failure",
        "process-session.start",
        "the caller-owned process spawner failed",
      );
      this.#error = failureRecord(error);
      this.#state = "failed";
      this.#publish();
      this.resolveTermination(token);
      throw error;
    }
    this.#child = child;
    this.#readersActive = true;
    try {
      this.attachChild(child, token);
    } catch {
      const error = this.error(
        "spawn-failure",
        "process-session.start",
        "the spawned process boundary is malformed",
      );
      this.requestFailure(error, "process-session.start");
      await this.stopCurrent("failed");
      throw error;
    }
    if (this.#child === null) return this.snapshot;
    this.#state = "running";
    this.#publish();
    return this.snapshot;
  }

  private attachChild(child: ProcessSessionChild, token: number): void {
    this.register(child, "error", () => {
      if (this.#stopReason !== null) return;
      this.requestFailure(
        this.error("process-failure", "process-session.process", "the child process failed"),
        "process-session.process",
      );
    });
    this.register(child, "exit", (...arguments_: readonly unknown[]) => {
      this.finishFromExit(token, normalizeExit(arguments_[0], arguments_[1]));
    });
    this.register(child, "close", (...arguments_: readonly unknown[]) => {
      if (this.#exit !== null) return;
      this.finishFromExit(token, normalizeExit(arguments_[0], arguments_[1]));
    });
    this.attachOutput(child.stdout ?? null, "stdout", token);
    this.attachOutput(child.stderr ?? null, "stderr", token);
  }

  private attachOutput(
    stream: ProcessSessionReadable | null,
    output: ProcessSessionOutputStream,
    token: number,
  ): void {
    if (stream === null) return;
    this.register(stream, "data", (chunk) => {
      if (this.#terminationToken !== token || this.#child === null) return;
      this.receiveOutput(output, chunk);
    });
    this.register(stream, "error", () => {
      if (this.#stopReason !== null) return;
      this.requestFailure(
        this.error("process-failure", `process-session.${output}`, "the child output failed"),
        `process-session.${output}`,
      );
    });
  }

  private receiveOutput(stream: ProcessSessionOutputStream, input: unknown): void {
    let bytes: Uint8Array;
    try {
      bytes = copyInput(input, `process-session.${stream}`);
    } catch (cause: unknown) {
      const error =
        cause instanceof ProcessSessionError
          ? cause
          : this.error("process-failure", `process-session.${stream}`, "child output is invalid");
      this.requestFailure(error, `process-session.${stream}`);
      return;
    }
    if (bytes.byteLength === 0) return;
    const outputBytes = this.#stdoutBytes + this.#stderrBytes;
    if (outputBytes + bytes.byteLength > this.#limits.maxOutputBytes) {
      this.requestFailure(
        this.error("output-limit", `process-session.${stream}`, "the output limit was exceeded"),
        `process-session.${stream}`,
      );
      return;
    }
    if (this.#bufferedOutputBytes + bytes.byteLength > this.#limits.maxBufferedOutputBytes) {
      this.requestFailure(
        this.error(
          "buffer-limit",
          `process-session.${stream}`,
          "the unread output limit was exceeded",
        ),
        `process-session.${stream}`,
      );
      return;
    }
    const queued: ProcessSessionQueuedOutput = {
      generation: this.#generation,
      stream,
      bytes,
      offset: 0,
    };
    this.#queue.push(queued);
    this.#bufferedOutputBytes += bytes.byteLength;
    if (stream === "stdout") this.#stdoutBytes += bytes.byteLength;
    else this.#stderrBytes += bytes.byteLength;
    if (this.#bufferedOutputBytes >= this.#limits.maxBufferedOutputBytes) {
      this.setBackpressured(true);
    }
    this.#publish();
  }

  private inputDrained(): void {
    if (!this.#inputBackpressured) return;
    this.#inputBackpressured = false;
    this.#publish();
  }

  private setBackpressured(value: boolean): void {
    if (this.#backpressured === value) return;
    this.#backpressured = value;
    const stdout = this.#child?.stdout;
    const stderr = this.#child?.stderr;
    for (const stream of [stdout, stderr]) {
      if (stream === null || stream === undefined) continue;
      try {
        if (value) stream.pause?.();
        else stream.resume?.();
      } catch {
        if (this.#stopReason === null) {
          this.requestFailure(
            this.error(
              "process-failure",
              "process-session.backpressure",
              "child flow control failed",
            ),
            "process-session.backpressure",
          );
        }
      }
    }
  }

  private resumeWatermark(): number {
    return Math.floor(this.#limits.maxBufferedOutputBytes / 2);
  }

  private stopCurrent(reason: ProcessSessionStopReason): Promise<ProcessSessionSnapshot> {
    const child = this.#child;
    const termination = this.#termination;
    if (child === null || termination === null) return Promise.resolve(this.snapshot);
    this.beginStop(child, reason);
    return termination.promise;
  }

  private beginStop(child: ProcessSessionChild, reason: ProcessSessionStopReason): void {
    if (this.#stopReason !== null) return;
    this.#stopReason = reason;
    this.#state = "stopping";
    this.#readersActive = false;
    this.detachOutputReaders();
    this.destroyStreams(child);
    this.#publish();
    try {
      if (!child.kill("SIGTERM")) {
        this.finishFromExit(this.#terminationToken, { code: null, signal: "SIGTERM" });
      } else if (this.#child === null) {
        return;
      } else {
        const token = this.#terminationToken;
        try {
          const timer = this.#scheduler.schedule(() => {
            this.forceKill(token);
          }, this.#limits.cancelGraceMs);
          if (this.#child === null) timer.cancel();
          else this.#cancelTimer = timer;
        } catch {
          this.forceKill(token);
        }
      }
    } catch {
      this.#error ??= Object.freeze({
        code: "process-failure" as const,
        operation: "process-session.stop",
      });
      this.finishFromExit(this.#terminationToken, { code: null, signal: "SIGTERM" });
    }
  }

  private forceKill(token: number): void {
    if (this.#terminationToken !== token || this.#child === null) return;
    try {
      this.#child.kill("SIGKILL");
    } catch {
      this.#error ??= Object.freeze({
        code: "process-failure" as const,
        operation: "process-session.force-kill",
      });
    }
    if (this.#child === null) return;
    try {
      const timer = this.#scheduler.schedule(() => {
        if (this.#terminationToken !== token || this.#child === null) return;
        this.#error ??= Object.freeze({
          code: "cleanup-timeout" as const,
          operation: "process-session.close",
        });
        this.finishFromExit(token, { code: null, signal: "SIGKILL" });
      }, this.#limits.forceKillMs);
      if (this.#child === null) timer.cancel();
      else this.#forceKillTimer = timer;
    } catch {
      this.#error ??= Object.freeze({
        code: "cleanup-timeout" as const,
        operation: "process-session.close",
      });
      this.finishFromExit(token, { code: null, signal: "SIGKILL" });
    }
  }

  private requestFailure(error: ProcessSessionError, operation: string): void {
    if (this.#child === null || this.#state === "closed" || this.#state === "failed") return;
    this.#error = failureRecord(error, operation);
    const termination = this.#termination;
    if (termination !== null && this.#child !== null) this.beginStop(this.#child, "failed");
  }

  private finishFromExit(token: number, exit: ProcessSessionExit): void {
    if (this.#terminationToken !== token || this.#child === null) return;
    this.#exit = exit;
    this.#cancelTimer?.cancel();
    this.#cancelTimer = null;
    this.#forceKillTimer?.cancel();
    this.#forceKillTimer = null;
    const child = this.#child;
    this.#child = null;
    this.detachAll();
    this.destroyStreams(child);
    this.#readersActive = false;
    this.#backpressured = false;
    this.#inputBackpressured = false;
    if (
      this.#error === null &&
      this.#stopReason === null &&
      (exit.signal !== null || (exit.code !== null && exit.code !== 0))
    ) {
      this.#error = Object.freeze({
        code: "process-failure" as const,
        operation: "process-session.exit",
      });
    }
    if (this.#closed || this.#stopReason === "close") this.#state = "closed";
    else if (
      this.#error !== null ||
      this.#stopReason === "failed" ||
      (exit.code !== null && exit.code !== 0)
    )
      this.#state = "failed";
    else this.#state = "exited";
    this.#publish();
    this.resolveTermination(token);
  }

  private resolveTermination(token: number): void {
    if (this.#terminationToken !== token) return;
    const termination = this.#termination;
    if (termination === null) return;
    this.#termination = null;
    termination.resolve(this.snapshot);
  }

  private detachOutputReaders(): void {
    const outputRegistrations = this.#registrations.filter(
      ({ event }) => event === "data" || event === "error",
    );
    for (const registration of outputRegistrations) this.detach(registration);
  }

  private destroyStreams(child: ProcessSessionChild): void {
    const streams = [child.stdin, child.stdout, child.stderr];
    for (const stream of streams) {
      if (stream === null || stream === undefined) continue;
      try {
        stream.destroy?.();
      } catch {
        // Cleanup must continue even when an injected stream rejects destroy.
      }
    }
  }

  private register(
    source: {
      on(event: string, listener: ProcessSessionListener): unknown;
      removeListener(event: string, listener: ProcessSessionListener): unknown;
    },
    event: string,
    listener: ProcessSessionListener,
  ): void {
    source.on(event, listener);
    this.#registrations.push({ source, event, listener });
  }

  private detach(registration: ProcessSessionRegistration): void {
    const index = this.#registrations.indexOf(registration);
    if (index < 0) return;
    this.#registrations.splice(index, 1);
    try {
      registration.source.removeListener(registration.event, registration.listener);
    } catch {
      // A dying child cannot make reader cleanup retry forever.
    }
  }

  private detachAll(): void {
    for (const registration of this.#registrations.slice()) this.detach(registration);
  }

  #publish(): void {
    this.#revision += 1n;
    const snapshot = this.snapshot;
    for (const listener of Array.from(this.#listeners)) {
      try {
        listener(snapshot);
      } catch {
        this.#listenerFailure ??= Object.freeze({
          code: "listener-failure",
          operation: "process-session.notify",
        });
        this.#listeners.delete(listener);
      }
    }
  }

  private error(
    code: ProcessSessionErrorCode,
    operation: string,
    message: string,
  ): ProcessSessionError {
    return new ProcessSessionError(code, operation, message);
  }
}

export { ProcessSession as ProcessSessionController };
export type ProcessSessionControllerOptions = ProcessSessionOptions;

export function createProcessSession(options: ProcessSessionOptions): ProcessSession {
  return new ProcessSession(options);
}
