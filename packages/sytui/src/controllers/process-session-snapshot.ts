import type { ProcessSessionSnapshot } from "./process-session-types.ts";
import {
  MAX_PROCESS_SESSION_LISTENERS,
  processSessionError,
  type ProcessSessionRuntime,
} from "./process-session-state.ts";

export function createProcessSessionSnapshot(
  runtime: ProcessSessionRuntime,
): ProcessSessionSnapshot {
  return Object.freeze({
    kind: "process-session" as const,
    revision: runtime.revision,
    state: runtime.state,
    generation: runtime.generation,
    command: runtime.command,
    stdoutBytes: runtime.stdoutBytes,
    stderrBytes: runtime.stderrBytes,
    outputBytes: runtime.stdoutBytes + runtime.stderrBytes,
    bufferedOutputBytes: runtime.bufferedOutputBytes,
    backpressured: runtime.backpressured,
    inputBytes: runtime.inputBytes,
    inputBackpressured: runtime.inputBackpressured,
    readersActive: runtime.readersActive,
    childActive: runtime.child !== null,
    cleanupPending: runtime.child !== null && runtime.stopReason !== null,
    aborted: runtime.aborted,
    stopReason: runtime.stopReason,
    exit: runtime.exit,
    error: runtime.error,
    cleanupFailures: Object.freeze([...runtime.cleanupFailures]),
    listenerFailure: runtime.listenerFailure,
  });
}

export function subscribeProcessSession(
  runtime: ProcessSessionRuntime,
  listener: (snapshot: ProcessSessionSnapshot) => void,
): () => void {
  if (typeof listener !== "function") {
    throw processSessionError(
      "invalid-state",
      "process-session.subscribe",
      "a snapshot listener is required",
    );
  }
  if (runtime.listeners.size >= MAX_PROCESS_SESSION_LISTENERS) {
    throw processSessionError(
      "invalid-state",
      "process-session.subscribe",
      "snapshot listener capacity exceeded",
    );
  }
  runtime.listeners.add(listener);
  let subscribed = true;
  return (): void => {
    if (!subscribed) return;
    subscribed = false;
    runtime.listeners.delete(listener);
  };
}

export function publishProcessSessionSnapshot(runtime: ProcessSessionRuntime): void {
  runtime.revision += 1n;
  const snapshot = createProcessSessionSnapshot(runtime);
  for (const listener of Array.from(runtime.listeners)) {
    try {
      listener(snapshot);
    } catch {
      runtime.listenerFailure ??= Object.freeze({
        code: "listener-failure",
        operation: "process-session.notify",
      });
      runtime.listeners.delete(listener);
    }
  }
}
