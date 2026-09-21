import type { NativeFacadeRuntime } from "./native-facade-construction.ts";
import {
  assertNativeFacadeHealthy,
  recordNativeFacadeError,
  reportRecoverableNativeFacadeError,
  takeNativeFacadeFailureRejection,
} from "./native-facade-error.ts";

export function assertNativeFacadeRuntimeHealthy<State>(runtime: NativeFacadeRuntime<State>): void {
  assertNativeFacadeHealthy(runtime.failure, runtime.orchestrator?.lastError);
}

export function recordNativeFacadeRuntimeError<State>(
  runtime: NativeFacadeRuntime<State>,
  error: unknown,
): void {
  recordNativeFacadeError(error, {
    getFailure: () => runtime.failure,
    onError: runtime.onError,
    rejectPendingInput: (cause) => runtime.rejectPendingNativeInput(cause),
    setFailure: (cause) => {
      runtime.failure = cause;
    },
    setLastError: (cause) => {
      runtime.lastError = cause;
    },
    takeFailureRejection: () =>
      takeNativeFacadeFailureRejection(
        () => runtime.rejectFailure,
        () => {
          runtime.rejectFailure = null;
        },
      ),
  });
}

export function recordNativeFacadeRuntimeRecoverableError<State>(
  runtime: NativeFacadeRuntime<State>,
  error: unknown,
): void {
  runtime.lastError = error;
  runtime.recoverableOutputFailure = error;
  reportRecoverableNativeFacadeError(error, runtime.onError, (cause) => runtime.recordError(cause));
}

export function rejectNativeFacadeRuntimeInput<State>(
  runtime: NativeFacadeRuntime<State>,
  error: unknown,
): void {
  const pending = runtime.pendingNativeInput;
  if (pending === null) return;
  runtime.pendingNativeInput = null;
  pending.reject(error);
}
