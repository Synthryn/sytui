import { nativeError } from "./native-output-boundary.ts";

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
  try {
    const result = onError(error);
    if (result !== undefined) void observeRecoverableNativeFacadeReporter(result, onReporterError);
  } catch (cause: unknown) {
    onReporterError(cause);
  }
}

export function scheduleNativeFacadeDisposal(
  dispose: () => Promise<void>,
  onError: (error: unknown) => void,
): void {
  void dispose().catch(onError);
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
  throw nativeError(error);
}

export function recordNativeFacadeError(error: unknown, state: NativeFacadeErrorState): void {
  state.rejectPendingInput(error);
  if (state.getFailure() === null) {
    state.setFailure(error);
    state.takeFailureRejection()?.(nativeError(error));
  }
  state.setLastError(error);
  if (state.onError === undefined) return;
  try {
    const result = state.onError(error);
    if (result !== undefined) void observeNativeFacadeReporter(result, state);
  } catch (cause: unknown) {
    if (state.getFailure() === null) state.setFailure(cause);
    state.setLastError(cause);
  }
}

async function observeNativeFacadeReporter(
  result: Promise<void>,
  state: NativeFacadeErrorState,
): Promise<void> {
  try {
    await result;
  } catch (cause: unknown) {
    if (state.getFailure() === null) state.setFailure(cause);
    state.setLastError(cause);
  }
}

async function observeRecoverableNativeFacadeReporter(
  result: Promise<void>,
  onReporterError: (error: unknown) => void,
): Promise<void> {
  try {
    await result;
  } catch (cause: unknown) {
    onReporterError(cause);
  }
}
