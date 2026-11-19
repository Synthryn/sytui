import { nativeFailure } from "./runtime/native-safe.ts";

interface NativeFacadeErrorState {
  readonly getFailure: () => unknown;
  readonly onError: ((error: unknown) => void | Promise<void>) | undefined;
  readonly rejectPendingInput: (error: unknown) => void;
  readonly setFailure: (error: unknown) => void;
  readonly setLastError: (error: unknown) => void;
  readonly takeFailureRejection: () => ((error: unknown) => void) | null;
}

export function reportRecoverableNativeFacadeError(
  error: unknown,
  onError: ((error: unknown) => void | Promise<void>) | undefined,
  onReporterError: (error: unknown) => void,
): void {
  if (onError === undefined) return;
  const failure = nativeFailure(error);
  try {
    const result = onError(failure);
    if (result !== undefined) void observeRecoverableNativeFacadeReporter(result, onReporterError);
  } catch (cause: unknown) {
    reportSafely(onReporterError, nativeFailure(cause, "native facade error reporting failed"));
  }
}

export function scheduleNativeFacadeDisposal(
  dispose: () => Promise<void>,
  onError: (error: unknown) => void,
): void {
  try {
    void dispose().catch((error: unknown) => {
      reportSafely(onError, nativeFailure(error, "native facade disposal failed"));
    });
  } catch (error: unknown) {
    reportSafely(onError, nativeFailure(error, "native facade disposal failed"));
  }
}

export function takeNativeFacadeFailureRejection(
  getRejection: () => ((error: unknown) => void) | null,
  clearRejection: () => void,
): ((error: unknown) => void) | null {
  let rejection: ((error: unknown) => void) | null = null;
  try {
    rejection = getRejection();
  } catch {
    // An unreadable rejection hook means there is nothing to settle.
    return null;
  }
  try {
    clearRejection();
  } catch {
    // A failed clear cannot prevent the caller from settling the waiter.
  }
  return rejection;
}

export function assertNativeFacadeHealthy(failure: unknown, orchestratorFailure: unknown): void {
  const error = failure ?? orchestratorFailure ?? null;
  if (error === null) return;
  throw nativeFailure(error);
}

export function ignoreNativeCommitAdmissionObserverError(
  error: unknown,
  failure: unknown,
): undefined {
  if (error === failure && isNativeCommitAdmissionObserverError(error)) return;
  throw error;
}

function isNativeCommitAdmissionObserverError(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  try {
    return "name" in value && value.name === "NativeCommitAdmissionObserverError";
  } catch {
    // A throwing name getter is not the observer error.
    return false;
  }
}

export function recordNativeFacadeError(error: unknown, state: NativeFacadeErrorState): void {
  const failure = nativeFailure(error);
  let settlementFailure: Error | null = null;
  try {
    state.rejectPendingInput(failure);
  } catch (cause: unknown) {
    settlementFailure = nativeFailure(cause, "native facade input settlement failed");
  }
  if (stateFailureIsEmpty(state)) {
    setStateFailure(failure, state);
    try {
      state.takeFailureRejection()?.(nativeFailure(failure));
    } catch (cause: unknown) {
      recordStateFailure(nativeFailure(cause, "native facade failure settlement failed"), state);
    }
  }
  if (settlementFailure !== null) recordStateFailure(settlementFailure, state);
  setStateLastError(failure, state);
  let onError: NativeFacadeErrorState["onError"];
  try {
    onError = state.onError;
  } catch (cause: unknown) {
    recordStateFailure(nativeFailure(cause, "native facade error observer lookup failed"), state);
    return;
  }
  if (onError === undefined) return;
  try {
    const result = onError(failure);
    if (result !== undefined) void observeNativeFacadeReporter(result, state);
  } catch (cause: unknown) {
    recordStateFailure(nativeFailure(cause, "native facade error reporting failed"), state);
  }
}

async function observeNativeFacadeReporter(
  result: Promise<void>,
  state: NativeFacadeErrorState,
): Promise<void> {
  try {
    await result;
  } catch (cause: unknown) {
    recordStateFailure(nativeFailure(cause, "native facade error reporting failed"), state);
  }
}

async function observeRecoverableNativeFacadeReporter(
  result: Promise<void>,
  onReporterError: (error: unknown) => void,
): Promise<void> {
  try {
    await result;
  } catch (cause: unknown) {
    reportSafely(onReporterError, nativeFailure(cause, "native facade error reporting failed"));
  }
}

function recordStateFailure(error: Error, state: NativeFacadeErrorState): void {
  if (stateFailureIsEmpty(state)) setStateFailure(error, state);
  setStateLastError(error, state);
}

function stateFailureIsEmpty(state: NativeFacadeErrorState): boolean {
  try {
    return state.getFailure() === null;
  } catch {
    // An unreadable failure slot is treated as empty so the new failure replaces it.
    return true;
  }
}

function setStateFailure(error: Error, state: NativeFacadeErrorState): void {
  try {
    state.setFailure(error);
  } catch {
    // Failure observers cannot prevent the remaining settlement work.
  }
}

function setStateLastError(error: Error, state: NativeFacadeErrorState): void {
  try {
    state.setLastError(error);
  } catch {
    // Failure observers cannot prevent the remaining settlement work.
  }
}

function reportSafely(report: (error: unknown) => void, error: unknown): void {
  try {
    report(error);
  } catch {
    // Error observers cannot prevent settlement or disposal.
  }
}
