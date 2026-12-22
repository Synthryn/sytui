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
  const rejection = getRejection();
  clearRejection();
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
  state.rejectPendingInput(failure);
  if (state.getFailure() === null) {
    state.setFailure(failure);
    state.takeFailureRejection()?.(nativeFailure(failure));
  }
  state.setLastError(failure);
  const onError = state.onError;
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
  if (state.getFailure() === null) state.setFailure(error);
  state.setLastError(error);
}

function reportSafely(report: (error: unknown) => void, error: unknown): void {
  try {
    report(error);
  } catch {
    // Error observers cannot prevent settlement or disposal.
  }
}
