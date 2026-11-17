import {
  type ProcessSessionCommand,
  type ProcessSessionOutputChunk,
  type ProcessSessionSnapshot,
  type ProcessSessionWriteReceipt,
} from "./process-session-types.ts";
import { copyInput, inputByteLength, normalizeCommand } from "./process-session-validation.ts";
import {
  inputDrained,
  launchProcessSession,
  register,
  requestFailure,
  resumeWatermark,
  setBackpressured,
  stopCurrent,
} from "./process-session-lifecycle.ts";
import { processSessionError, type ProcessSessionRuntime } from "./process-session-state.ts";
import {
  createProcessSessionSnapshot,
  publishProcessSessionSnapshot,
} from "./process-session-snapshot.ts";

export function startProcessSession(
  runtime: ProcessSessionRuntime,
  command: ProcessSessionCommand,
): Promise<ProcessSessionSnapshot> {
  const normalized = normalizeCommand(command);
  if (normalized === null) {
    return Promise.reject(
      processSessionError("invalid-command", "process-session.start", "a command is required"),
    );
  }
  return enqueueLifecycle(runtime, async () => {
    assertStartable(runtime, "process-session.start");
    assertNotAborted(runtime, "process-session.start");
    return launchProcessSession(runtime, normalized, "process-session.start");
  });
}

export function restartProcessSession(
  runtime: ProcessSessionRuntime,
  command?: ProcessSessionCommand,
): Promise<ProcessSessionSnapshot> {
  const requested = command === undefined ? runtime.command : normalizeCommand(command);
  return enqueueLifecycle(runtime, async () => {
    if (runtime.closed || runtime.closeRequested) {
      throw processSessionError(
        "invalid-state",
        "process-session.restart",
        "the session is closed",
      );
    }
    if (requested === null) {
      throw processSessionError(
        "invalid-command",
        "process-session.restart",
        "a previous or new command is required",
      );
    }
    assertNotAborted(runtime, "process-session.restart");
    if (runtime.child !== null) await stopCurrent(runtime, "restart");
    assertNotAborted(runtime, "process-session.restart");
    if (runtime.child !== null) {
      throw processSessionError(
        "cleanup-timeout",
        "process-session.restart",
        "the previous child has not exited",
      );
    }
    return launchProcessSession(runtime, requested, "process-session.restart");
  });
}

export function cancelProcessSession(
  runtime: ProcessSessionRuntime,
): Promise<ProcessSessionSnapshot> {
  return enqueueLifecycle(runtime, async () => {
    if (runtime.child === null) return createProcessSessionSnapshot(runtime);
    await stopCurrent(runtime, "cancelled");
    return createProcessSessionSnapshot(runtime);
  });
}

export function stopProcessSession(
  runtime: ProcessSessionRuntime,
): Promise<ProcessSessionSnapshot> {
  return cancelProcessSession(runtime);
}

export function closeProcessSession(
  runtime: ProcessSessionRuntime,
): Promise<ProcessSessionSnapshot> {
  return enqueueLifecycle(runtime, async () => {
    if (runtime.closed) return createProcessSessionSnapshot(runtime);
    runtime.closeRequested = true;
    if (runtime.child !== null) await stopCurrent(runtime, "close");
    if (runtime.child === null) {
      runtime.closed = true;
      runtime.state = "closed";
    }
    runtime.removeAbortListener?.();
    runtime.removeAbortListener = null;
    publishProcessSessionSnapshot(runtime);
    return createProcessSessionSnapshot(runtime);
  });
}

export function waitForProcessSessionExit(
  runtime: ProcessSessionRuntime,
): Promise<ProcessSessionSnapshot> {
  if (runtime.child === null || runtime.termination === null) {
    return Promise.resolve(createProcessSessionSnapshot(runtime));
  }
  return runtime.termination.promise;
}

export function writeProcessSession(
  runtime: ProcessSessionRuntime,
  input: Uint8Array | string,
): ProcessSessionWriteReceipt {
  if (runtime.state !== "running" || runtime.child === null) {
    throw processSessionError(
      "invalid-state",
      "process-session.write",
      "a running process session is required",
    );
  }
  const inputLength = inputByteLength(input, "process-session.write");
  if (inputLength === 0) {
    return Object.freeze({
      status: "accepted",
      bytes: 0,
      snapshot: createProcessSessionSnapshot(runtime),
    });
  }
  if (runtime.inputBackpressured) {
    throw processSessionError(
      "input-backpressure",
      "process-session.write",
      "wait for the child stdin drain event",
    );
  }
  if (runtime.inputBytes + inputLength > runtime.limits.maxInputBytes) {
    const error = processSessionError(
      "input-limit",
      "process-session.write",
      "the input limit was exceeded",
    );
    requestFailure(runtime, error, "process-session.write");
    throw error;
  }
  const bytes = copyInput(input, "process-session.write");
  const stdin = runtime.child.stdin;
  if (stdin === null || stdin === undefined) {
    throw processSessionError(
      "invalid-state",
      "process-session.write",
      "the process does not expose stdin",
    );
  }
  let accepted: boolean;
  try {
    accepted = stdin.write(bytes);
  } catch (cause: unknown) {
    const error = processSessionError(
      "process-failure",
      "process-session.write",
      "child stdin rejected input",
      cause,
    );
    requestFailure(runtime, error, "process-session.write");
    throw error;
  }
  runtime.inputBytes += bytes.byteLength;
  if (!accepted) {
    runtime.inputBackpressured = true;
    runtime.stdinDrainRegistration ??= register(runtime, stdin, "drain", () =>
      inputDrained(runtime),
    );
  }
  publishProcessSessionSnapshot(runtime);
  return Object.freeze({
    status: accepted ? "accepted" : "blocked",
    bytes: bytes.byteLength,
    snapshot: createProcessSessionSnapshot(runtime),
  });
}

export function endProcessSessionInput(runtime: ProcessSessionRuntime): void {
  const stdin = runtime.child?.stdin;
  if (stdin === null || stdin === undefined) return;
  try {
    stdin.end?.();
  } catch {
    requestFailure(
      runtime,
      processSessionError(
        "process-failure",
        "process-session.end-input",
        "child stdin close failed",
      ),
      "process-session.end-input",
    );
  }
}

export function drainProcessSessionOutput(
  runtime: ProcessSessionRuntime,
  maxBytes = runtime.limits.maxBufferedOutputBytes,
): readonly ProcessSessionOutputChunk[] {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw processSessionError(
      "invalid-state",
      "process-session.drain-output",
      "a positive output drain limit is required",
    );
  }
  const drained: ProcessSessionOutputChunk[] = [];
  let remaining = maxBytes;
  while (remaining > 0) {
    const queued = runtime.queue[0];
    if (queued === undefined) break;
    const available = queued.bytes.byteLength - queued.offset;
    const take = Math.min(available, remaining);
    const bytes = queued.bytes.slice(queued.offset, queued.offset + take);
    queued.offset += take;
    remaining -= take;
    runtime.bufferedOutputBytes -= take;
    drained.push(
      Object.freeze({
        generation: queued.generation,
        stream: queued.stream,
        bytes,
      }),
    );
    if (queued.offset === queued.bytes.byteLength) runtime.queue.shift();
  }
  if (drained.length === 0) return Object.freeze([]);
  if (runtime.backpressured && runtime.bufferedOutputBytes <= resumeWatermark(runtime)) {
    setBackpressured(runtime, false);
  }
  publishProcessSessionSnapshot(runtime);
  return Object.freeze(drained);
}

function enqueueLifecycle<Value>(
  runtime: ProcessSessionRuntime,
  operation: () => Promise<Value>,
): Promise<Value> {
  const result = runtime.lifecycleTail.then(operation, operation);
  runtime.lifecycleTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function assertStartable(runtime: ProcessSessionRuntime, operation: string): void {
  if (runtime.closed || runtime.closeRequested) {
    throw processSessionError("invalid-state", operation, "the session is closed or closing");
  }
  if (runtime.state !== "idle") {
    throw processSessionError("invalid-state", operation, "an idle session is required");
  }
}

function assertNotAborted(runtime: ProcessSessionRuntime, operation: string): void {
  if (runtime.aborted) {
    throw processSessionError("aborted", operation, "the session abort signal is latched");
  }
}
