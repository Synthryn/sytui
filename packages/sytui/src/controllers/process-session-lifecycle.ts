import {
  ProcessSessionError,
  type ProcessSessionChild,
  type ProcessSessionCommand,
  type ProcessSessionExit,
  type ProcessSessionOutputStream,
  type ProcessSessionReadable,
  type ProcessSessionSnapshot,
  type ProcessSessionStopReason,
  type ProcessSessionWritable,
} from "./process-session-types.ts";
import {
  copyInput,
  deferred,
  failureRecord,
  inputByteLength,
  isProcessChild,
  normalizeExit,
} from "./process-session-validation.ts";
import {
  processSessionError,
  type ProcessSessionEventSource,
  type ProcessSessionRegistration,
  type ProcessSessionRuntime,
} from "./process-session-state.ts";
import {
  createProcessSessionSnapshot,
  publishProcessSessionSnapshot,
} from "./process-session-snapshot.ts";

export async function launchProcessSession(
  runtime: ProcessSessionRuntime,
  command: ProcessSessionCommand,
  operation: string,
): Promise<ProcessSessionSnapshot> {
  assertNotAborted(runtime, operation);
  runtime.generation += 1n;
  runtime.command = command;
  runtime.state = "starting";
  runtime.stdoutBytes = 0;
  runtime.stderrBytes = 0;
  runtime.inputBytes = 0;
  runtime.inputBackpressured = false;
  runtime.bufferedOutputBytes = 0;
  runtime.queue = [];
  runtime.backpressured = false;
  runtime.stopReason = null;
  runtime.exit = null;
  runtime.error = null;
  runtime.cleanupFailures = [];
  runtime.stopOutcome = null;
  runtime.stopDeadline = null;
  runtime.stdinDrainRegistration = null;
  runtime.termination = deferred<ProcessSessionSnapshot>();
  runtime.terminationToken += 1;
  const token = runtime.terminationToken;
  publishProcessSessionSnapshot(runtime);
  let child: ProcessSessionChild;
  try {
    const candidate: unknown = runtime.spawn(command);
    if (!isProcessChild(candidate)) throw new Error("invalid process boundary");
    child = candidate;
  } catch (cause: unknown) {
    const error = processSessionError(
      "spawn-failure",
      "process-session.start",
      "the caller-owned process spawner failed",
      cause,
    );
    runtime.error = failureRecord(error);
    runtime.state = "failed";
    publishProcessSessionSnapshot(runtime);
    resolveTermination(runtime, token);
    throw error;
  }
  runtime.child = child;
  runtime.readersActive = true;
  try {
    attachChild(runtime, child, token);
  } catch (cause: unknown) {
    const error = processSessionError(
      "spawn-failure",
      "process-session.start",
      "the spawned process boundary is malformed",
      cause,
    );
    requestFailure(runtime, error, "process-session.start");
    await stopCurrent(runtime, "failed");
    throw error;
  }
  if (runtime.child === null) return createProcessSessionSnapshot(runtime);
  runtime.state = "running";
  publishProcessSessionSnapshot(runtime);
  return createProcessSessionSnapshot(runtime);
}

function assertNotAborted(runtime: ProcessSessionRuntime, operation: string): void {
  if (runtime.aborted) {
    throw processSessionError("aborted", operation, "the session abort signal is latched");
  }
}

function attachChild(
  runtime: ProcessSessionRuntime,
  child: ProcessSessionChild,
  token: number,
): void {
  attachInput(runtime, child.stdin ?? null, token);
  register(runtime, child, "error", () => {
    if (runtime.stopReason !== null) return;
    requestFailure(
      runtime,
      processSessionError("process-failure", "process-session.process", "the child process failed"),
      "process-session.process",
    );
  });
  register(runtime, child, "exit", (...arguments_: readonly unknown[]) => {
    finishFromExit(runtime, token, normalizeExit(arguments_[0], arguments_[1]));
  });
  register(runtime, child, "close", (...arguments_: readonly unknown[]) => {
    if (runtime.exit !== null) return;
    finishFromExit(runtime, token, normalizeExit(arguments_[0], arguments_[1]));
  });
  attachOutput(runtime, child.stdout ?? null, "stdout", token);
  attachOutput(runtime, child.stderr ?? null, "stderr", token);
}

function attachInput(
  runtime: ProcessSessionRuntime,
  stdin: ProcessSessionWritable | null,
  token: number,
): void {
  if (stdin === null) return;
  register(runtime, stdin, "error", () => {
    if (runtime.terminationToken !== token || runtime.child === null || runtime.stopReason !== null)
      return;
    requestFailure(
      runtime,
      processSessionError("process-failure", "process-session.stdin", "child stdin failed"),
      "process-session.stdin",
    );
  });
}

function attachOutput(
  runtime: ProcessSessionRuntime,
  stream: ProcessSessionReadable | null,
  output: ProcessSessionOutputStream,
  token: number,
): void {
  if (stream === null) return;
  register(runtime, stream, "data", (chunk) => {
    if (runtime.terminationToken !== token || runtime.child === null || runtime.stopReason !== null)
      return;
    receiveOutput(runtime, output, chunk);
  });
  register(runtime, stream, "error", () => {
    if (runtime.stopReason !== null) return;
    requestFailure(
      runtime,
      processSessionError(
        "process-failure",
        `process-session.${output}`,
        "the child output failed",
      ),
      `process-session.${output}`,
    );
  });
}

function receiveOutput(
  runtime: ProcessSessionRuntime,
  stream: ProcessSessionOutputStream,
  input: unknown,
): void {
  let inputLength: number;
  try {
    inputLength = inputByteLength(input, `process-session.${stream}`);
  } catch (cause: unknown) {
    const error =
      cause instanceof ProcessSessionError
        ? cause
        : processSessionError(
            "process-failure",
            `process-session.${stream}`,
            "child output is invalid",
          );
    requestFailure(runtime, error, `process-session.${stream}`);
    return;
  }
  if (inputLength === 0 || runtime.stopReason !== null) return;
  const outputBytes = runtime.stdoutBytes + runtime.stderrBytes;
  if (outputBytes + inputLength > runtime.limits.maxOutputBytes) {
    requestFailure(
      runtime,
      processSessionError(
        "output-limit",
        `process-session.${stream}`,
        "the output limit was exceeded",
      ),
      `process-session.${stream}`,
    );
    return;
  }
  if (runtime.bufferedOutputBytes + inputLength > runtime.limits.maxBufferedOutputBytes) {
    requestFailure(
      runtime,
      processSessionError(
        "buffer-limit",
        `process-session.${stream}`,
        "the unread output limit was exceeded",
      ),
      `process-session.${stream}`,
    );
    return;
  }
  const bytes = copyInput(input, `process-session.${stream}`);
  runtime.queue.push({
    generation: runtime.generation,
    stream,
    bytes,
    offset: 0,
  });
  runtime.bufferedOutputBytes += bytes.byteLength;
  if (stream === "stdout") runtime.stdoutBytes += bytes.byteLength;
  else runtime.stderrBytes += bytes.byteLength;
  if (runtime.bufferedOutputBytes >= runtime.limits.maxBufferedOutputBytes) {
    setBackpressured(runtime, true);
  }
  publishProcessSessionSnapshot(runtime);
}

export function inputDrained(runtime: ProcessSessionRuntime): void {
  if (!runtime.inputBackpressured) return;
  const registration = runtime.stdinDrainRegistration;
  runtime.stdinDrainRegistration = null;
  if (registration !== null) detach(runtime, registration);
  runtime.inputBackpressured = false;
  publishProcessSessionSnapshot(runtime);
}

export function setBackpressured(runtime: ProcessSessionRuntime, value: boolean): void {
  if (runtime.backpressured === value) return;
  runtime.backpressured = value;
  const stdout = runtime.child?.stdout;
  const stderr = runtime.child?.stderr;
  for (const stream of [stdout, stderr]) {
    if (stream === null || stream === undefined) continue;
    try {
      if (value) stream.pause?.();
      else stream.resume?.();
    } catch {
      if (runtime.stopReason === null) {
        requestFailure(
          runtime,
          processSessionError(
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

export function stopCurrent(
  runtime: ProcessSessionRuntime,
  reason: ProcessSessionStopReason,
): Promise<ProcessSessionSnapshot> {
  const child = runtime.child;
  const termination = runtime.termination;
  if (child === null || termination === null)
    return Promise.resolve(createProcessSessionSnapshot(runtime));
  if (runtime.stopOutcome !== null) return Promise.resolve(runtime.stopOutcome);
  beginStop(runtime, child, reason);
  if (runtime.stopOutcome !== null) return Promise.resolve(runtime.stopOutcome);
  const stopDeadline = runtime.stopDeadline;
  return stopDeadline === null
    ? termination.promise
    : Promise.race([termination.promise, stopDeadline.promise]);
}

function beginStop(
  runtime: ProcessSessionRuntime,
  child: ProcessSessionChild,
  reason: ProcessSessionStopReason,
): void {
  if (runtime.stopReason !== null) return;
  runtime.stopReason = reason;
  runtime.state = "stopping";
  runtime.readersActive = false;
  runtime.stopDeadline = deferred<ProcessSessionSnapshot>();
  pauseStreams(runtime, child);
  try {
    child.stdin?.end?.();
  } catch {
    recordCleanupFailure(runtime, "process-session.stdin-close");
  }
  publishProcessSessionSnapshot(runtime);
  try {
    if (!child.kill("SIGTERM")) recordCleanupFailure(runtime, "process-session.stop");
    if (runtime.child === null) return;
    const token = runtime.terminationToken;
    try {
      const timer = runtime.scheduler.schedule(() => {
        forceKill(runtime, token);
      }, runtime.limits.cancelGraceMs);
      if (runtime.child === null || runtime.stopOutcome !== null) timer.cancel();
      else runtime.cancelTimer = timer;
    } catch {
      recordCleanupFailure(runtime, "process-session.stop-schedule");
      forceKill(runtime, token);
    }
  } catch {
    recordCleanupFailure(runtime, "process-session.stop");
    forceKill(runtime, runtime.terminationToken);
  }
}

function forceKill(runtime: ProcessSessionRuntime, token: number): void {
  if (runtime.terminationToken !== token || runtime.child === null) return;
  runtime.cancelTimer = null;
  try {
    if (!runtime.child.kill("SIGKILL")) recordCleanupFailure(runtime, "process-session.force-kill");
  } catch {
    recordCleanupFailure(runtime, "process-session.force-kill");
  }
  if (runtime.child === null) return;
  scheduleForceKill(runtime, token);
}

function scheduleForceKill(runtime: ProcessSessionRuntime, token: number): void {
  if (runtime.terminationToken !== token || runtime.child === null) return;
  try {
    const timer = runtime.scheduler.schedule(() => {
      if (runtime.terminationToken !== token || runtime.child === null) return;
      cleanupTimedOut(runtime, token);
    }, runtime.limits.forceKillMs);
    if (runtime.child === null || runtime.stopOutcome !== null) timer.cancel();
    else runtime.forceKillTimer = timer;
  } catch {
    cleanupTimedOut(runtime, token);
  }
}

function pauseStreams(runtime: ProcessSessionRuntime, child: ProcessSessionChild): void {
  for (const stream of [child.stdout, child.stderr]) {
    if (stream === null || stream === undefined) continue;
    try {
      stream.pause?.();
    } catch {
      recordCleanupFailure(runtime, "process-session.reader-pause");
    }
  }
}

function cleanupTimedOut(runtime: ProcessSessionRuntime, token: number): void {
  if (runtime.terminationToken !== token || runtime.child === null) return;
  runtime.forceKillTimer = null;
  recordCleanupFailure(runtime, "process-session.cleanup-timeout", true);
  runtime.state = "failed";
  publishProcessSessionSnapshot(runtime);
  runtime.stopOutcome = createProcessSessionSnapshot(runtime);
  runtime.stopDeadline?.resolve(runtime.stopOutcome);
  runtime.stopDeadline = null;
}

export function requestFailure(
  runtime: ProcessSessionRuntime,
  error: ProcessSessionError,
  operation: string,
): void {
  if (runtime.child === null || runtime.state === "closed" || runtime.state === "failed") return;
  runtime.error = failureRecord(error, operation);
  const termination = runtime.termination;
  if (termination !== null && runtime.child !== null) beginStop(runtime, runtime.child, "failed");
}

function recordCleanupFailure(
  runtime: ProcessSessionRuntime,
  operation: string,
  timeout = false,
): void {
  const code = timeout ? ("cleanup-timeout" as const) : ("cleanup-failure" as const);
  const failure = Object.freeze({ code, operation });
  if (!runtime.cleanupFailures.some((candidate) => candidate.code === code)) {
    runtime.cleanupFailures.push(failure);
  }
  if (runtime.error === null || (timeout && runtime.error.code === "cleanup-failure")) {
    runtime.error = failure;
  }
}

function finishFromExit(
  runtime: ProcessSessionRuntime,
  token: number,
  exit: ProcessSessionExit,
): void {
  if (runtime.terminationToken !== token || runtime.child === null) return;
  runtime.exit = exit;
  runtime.cancelTimer?.cancel();
  runtime.cancelTimer = null;
  runtime.forceKillTimer?.cancel();
  runtime.forceKillTimer = null;
  const child = runtime.child;
  runtime.child = null;
  detachAll(runtime);
  destroyStreams(child);
  runtime.readersActive = false;
  runtime.backpressured = false;
  runtime.inputBackpressured = false;
  if (
    runtime.error === null &&
    runtime.stopReason === null &&
    (exit.signal !== null || (exit.code !== null && exit.code !== 0))
  ) {
    runtime.error = Object.freeze({
      code: "process-failure" as const,
      operation: "process-session.exit",
    });
  }
  if (runtime.closeRequested || runtime.stopReason === "close") {
    runtime.state = "closed";
    runtime.closed = true;
    runtime.removeAbortListener?.();
    runtime.removeAbortListener = null;
  } else if (
    runtime.error !== null ||
    runtime.stopReason === "failed" ||
    (exit.code !== null && exit.code !== 0)
  )
    runtime.state = "failed";
  else runtime.state = "exited";
  publishProcessSessionSnapshot(runtime);
  runtime.stopOutcome = createProcessSessionSnapshot(runtime);
  runtime.stopDeadline?.resolve(runtime.stopOutcome);
  runtime.stopDeadline = null;
  resolveTermination(runtime, token);
}

function resolveTermination(runtime: ProcessSessionRuntime, token: number): void {
  if (runtime.terminationToken !== token) return;
  const termination = runtime.termination;
  if (termination === null) return;
  runtime.termination = null;
  termination.resolve(createProcessSessionSnapshot(runtime));
}

function destroyStreams(child: ProcessSessionChild): void {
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

export function register(
  runtime: ProcessSessionRuntime,
  source: ProcessSessionEventSource,
  event: string,
  listener: (...arguments_: readonly unknown[]) => void,
): ProcessSessionRegistration {
  source.on(event, listener);
  const registration = { source, event, listener };
  runtime.registrations.push(registration);
  return registration;
}

function detach(runtime: ProcessSessionRuntime, registration: ProcessSessionRegistration): void {
  const index = runtime.registrations.indexOf(registration);
  if (index < 0) return;
  runtime.registrations.splice(index, 1);
  if (runtime.stdinDrainRegistration === registration) runtime.stdinDrainRegistration = null;
  try {
    registration.source.removeListener(registration.event, registration.listener);
  } catch {
    // A dying child cannot make reader cleanup retry forever.
  }
}

function detachAll(runtime: ProcessSessionRuntime): void {
  for (const registration of runtime.registrations.slice()) detach(runtime, registration);
}

export function resumeWatermark(runtime: ProcessSessionRuntime): number {
  return Math.floor(runtime.limits.maxBufferedOutputBytes / 2);
}
