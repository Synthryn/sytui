import {
  type ModeLeaseRequest,
  type ModeLeaseToken,
  type ModeRestoreReport,
  type TerminalMode,
} from "./mode-lease.ts";
import type { WriterSnapshot } from "./writer.ts";
import {
  type SessionCloseReport,
  type SessionRuntime,
  type TerminalSessionSnapshot,
} from "./session-receipt.ts";
import {
  assertInteractive,
  TerminalSessionError,
  type TerminalSessionError as SessionError,
  toSessionError,
} from "./session-validation.ts";

export function open(runtime: SessionRuntime): Promise<TerminalSessionSnapshot> {
  if (runtime.state === "active") return Promise.resolve(runtime.snapshot);
  if (runtime.state === "opening" && runtime.openOperation !== null) {
    return runtime.openOperation;
  }
  if (runtime.state !== "new") {
    return Promise.reject(
      new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "a new or active session",
        runtime.state,
        "open a session only once",
      ),
    );
  }
  runtime.state = "opening";
  const operation = openExclusive(runtime);
  let tracked: Promise<TerminalSessionSnapshot>;
  tracked = operation.then(
    (snapshot) => {
      if (runtime.openOperation === tracked) runtime.openOperation = null;
      return snapshot;
    },
    (cause: unknown) => {
      if (runtime.openOperation === tracked) runtime.openOperation = null;
      throw cause;
    },
  );
  runtime.openOperation = tracked;
  return tracked;
}

async function openExclusive(runtime: SessionRuntime): Promise<TerminalSessionSnapshot> {
  try {
    for (const mode of runtime.initialModes) {
      await acquireModeInternal(runtime, mode, {});
      if (runtime.state !== "opening") {
        throw new TerminalSessionError(
          runtime.state === "closing" || runtime.state === "closed"
            ? "SYTUI_SESSION_CLOSED"
            : "SYTUI_SESSION_INVALID_STATE",
          "an opening terminal session",
          runtime.state,
          "finish opening before closing or changing the session state",
        );
      }
    }
    runtime.state = "active";
    return runtime.snapshot;
  } catch (cause: unknown) {
    if (runtime.state === "opening") runtime.state = "failed";
    if (runtime.closeOperation === null) await close(runtime);
    throw toSessionError(cause, "open");
  }
}

export async function acquireMode(
  runtime: SessionRuntime,
  mode: TerminalMode,
  request: Readonly<Partial<ModeLeaseRequest>> = {},
): Promise<ModeLeaseToken> {
  assertInteractive(runtime);
  return acquireModeInternal(runtime, mode, request);
}

async function acquireModeInternal(
  runtime: SessionRuntime,
  mode: TerminalMode,
  request: Readonly<Partial<ModeLeaseRequest>>,
): Promise<ModeLeaseToken> {
  const token = await runtime.modes.acquire(mode, {
    surfaceId: request.surfaceId ?? runtime.surfaceId,
    surfaceKind: request.surfaceKind ?? runtime.surfaceKind,
  });
  runtime.modeTokens.push(token);
  return token;
}

export async function suspend(runtime: SessionRuntime): Promise<ModeRestoreReport> {
  assertInteractive(runtime);
  try {
    runtime.writer.suspend();
    runtime.state = "suspended";
    runtime.invalidateBaseline();
  } catch (cause: unknown) {
    runtime.state = "failed";
    throw toSessionError(cause, "suspend");
  }
  return runtime.enqueueLifecycle(async () => {
    try {
      const report = await runtime.modes.suspend();
      if (report.errors.length > 0 && runtime.state === "suspended") runtime.state = "failed";
      return report;
    } catch (cause: unknown) {
      if (runtime.state === "suspended") runtime.state = "failed";
      throw toSessionError(cause, "suspend");
    }
  });
}

export function suspendSync(runtime: SessionRuntime): ModeRestoreReport {
  assertInteractive(runtime);
  try {
    runtime.writer.suspend();
    runtime.state = "suspended";
    runtime.invalidateBaseline();
    const report = runtime.modes.suspendSync();
    if (report.errors.length > 0 && runtime.state === "suspended") runtime.state = "failed";
    return report;
  } catch (cause: unknown) {
    runtime.state = "failed";
    throw toSessionError(cause, "suspend");
  }
}

export async function resume(runtime: SessionRuntime): Promise<ModeRestoreReport> {
  if (runtime.state !== "suspended") {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a suspended session",
      runtime.state,
      "resume only after suspend or detach",
    );
  }
  const lifecycleGeneration = runtime.lifecycleGeneration;
  return runtime.enqueueLifecycle(async () => {
    try {
      const report = await runtime.modes.resume();
      if (report.errors.length > 0) {
        if (runtime.state === "suspended") runtime.state = "failed";
        return report;
      }
      if (lifecycleGeneration !== runtime.lifecycleGeneration || runtime.state !== "suspended") {
        return report;
      }
      runtime.writer.resume();
      runtime.state = "active";
      runtime.invalidateBaseline();
      return report;
    } catch (cause: unknown) {
      if (runtime.state === "suspended") runtime.state = "failed";
      throw toSessionError(cause, "resume");
    }
  });
}

export function resumeSync(runtime: SessionRuntime): ModeRestoreReport {
  if (runtime.state !== "suspended") {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a suspended session",
      runtime.state,
      "resume only after suspend or detach",
    );
  }
  const lifecycleGeneration = runtime.lifecycleGeneration;
  try {
    const report = runtime.modes.resumeSync();
    if (report.errors.length > 0) {
      if (runtime.state === "suspended") runtime.state = "failed";
      return report;
    }
    if (lifecycleGeneration !== runtime.lifecycleGeneration || runtime.state !== "suspended") {
      return report;
    }
    runtime.writer.resume();
    runtime.state = "active";
    runtime.invalidateBaseline();
    return report;
  } catch (cause: unknown) {
    if (runtime.state === "suspended") runtime.state = "failed";
    throw toSessionError(cause, "resume");
  }
}

export async function fail(runtime: SessionRuntime, cause: unknown): Promise<SessionCloseReport> {
  if (runtime.state === "closed") {
    const report = runtime.closeReport;
    if (report === null) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_CLOSED",
        "a closed session with a close report",
        "closed session without a close report",
        "create a fresh terminal session",
      );
    }
    const error = toSessionError(cause, "failure");
    return Object.freeze({
      ...report,
      errors: Object.freeze([...report.errors, error]),
    });
  }
  runtime.state = "failed";
  runtime.invalidateBaseline();
  const report = await close(runtime);
  const error = toSessionError(cause, "failure");
  return Object.freeze({
    ...report,
    errors: Object.freeze([...report.errors, error]),
  });
}

export function close(runtime: SessionRuntime): Promise<SessionCloseReport> {
  if (runtime.closeReport !== null) return Promise.resolve(runtime.closeReport);
  if (runtime.closeOperation !== null) return runtime.closeOperation;
  runtime.state = "closing";
  runtime.invalidateBaseline();
  const operation = runtime.enqueueLifecycle(() => closeExclusive(runtime));
  runtime.closeOperation = operation;
  return operation;
}

async function closeExclusive(runtime: SessionRuntime): Promise<SessionCloseReport> {
  const errors: SessionError[] = [];
  for (let index = runtime.modeTokens.length - 1; index >= 0; index -= 1) {
    const token = runtime.modeTokens[index];
    if (token === undefined) continue;
    try {
      const result = await token.release();
      if (result.error !== null) errors.push(toSessionError(result.error, "restore"));
    } catch (cause: unknown) {
      errors.push(toSessionError(cause, "restore"));
    }
  }
  let modeReport: ModeRestoreReport;
  try {
    modeReport = await runtime.modes.close();
  } catch (cause: unknown) {
    errors.push(toSessionError(cause, "restore"));
    modeReport = Object.freeze({ restored: [], errors: [] });
  }
  errors.push(...modeReport.errors.map((error) => toSessionError(error, "restore")));
  let writer: WriterSnapshot;
  try {
    writer = await runtime.writer.close();
  } catch (cause: unknown) {
    errors.push(toSessionError(cause, "close writer"));
    writer = runtime.writer.snapshot;
  }
  try {
    runtime.parser.reset();
  } catch (cause: unknown) {
    errors.push(toSessionError(cause, "restore"));
  }
  runtime.state = "closed";
  runtime.closeReport = Object.freeze({
    state: "closed",
    modeReport,
    writer,
    errors: Object.freeze(errors),
  });
  return runtime.closeReport;
}
