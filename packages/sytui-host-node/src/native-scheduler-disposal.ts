import type { NativeSliceDrainReport } from "./native-scheduler.ts";
import type { NativeSessionHandle } from "./native.ts";
import { isNativeError, nativeFailure } from "./native-safe.ts";

export interface NativeSliceDisposalContext {
  readonly beforeSessionDispose: (() => void | Promise<void>) | undefined;
  readonly disposeSession: () => unknown[];
  readonly lateFailures: unknown[];
  readonly recordLateFailure: (error: unknown) => void;
  readonly getDisposeOperation: () => Promise<void> | null;
  readonly setDisposeOperation: (operation: Promise<void> | null) => void;
  readonly getRetainedFailures: () => readonly unknown[] | null;
  readonly setRetainedFailures: (failures: readonly unknown[] | null) => void;
  readonly failIdle: (error: unknown, retainForDisposal?: boolean) => void;
  readonly resolveIdleIfReady: (disposed?: boolean) => void;
}

export function disposeNativeSliceSession(
  session: NativeSessionHandle,
  sessionDisposed: boolean,
  markSessionDisposed: () => void,
  recordLateFailure: (error: unknown) => void,
): unknown[] {
  const failures: unknown[] = [];
  if (sessionDisposed) return failures;
  try {
    if (session.isDisposed()) {
      markSessionDisposed();
      return failures;
    }
  } catch {
    // The disposal attempt below remains the source of truth when a native
    // binding cannot report its current state.
  }
  try {
    session.dispose();
    let disposed: boolean | null = null;
    try {
      disposed = session.isDisposed();
    } catch (stateError: unknown) {
      const stateFailure = nativeFailure(
        stateError,
        "native scheduler session state inspection failed after disposal",
      );
      failures.push(stateFailure);
      recordLateFailure(stateFailure);
    }
    if (disposed === false) {
      const failure = nativeFailure(
        new Error("native scheduler session remained active after disposal"),
        "native scheduler session disposal did not complete",
      );
      failures.push(failure);
      recordLateFailure(failure);
    } else if (disposed === true) {
      markSessionDisposed();
    }
  } catch (error: unknown) {
    const failure = nativeFailure(error, "native scheduler session disposal failed");
    failures.push(failure);
    recordLateFailure(failure);
    try {
      if (session.isDisposed()) markSessionDisposed();
    } catch (stateError: unknown) {
      const stateFailure = nativeFailure(
        stateError,
        "native scheduler session state inspection failed after disposal",
      );
      failures.push(stateFailure);
      recordLateFailure(stateFailure);
    }
  }
  return failures;
}

export async function finishNativeSliceDispose(
  active: Promise<NativeSliceDrainReport>,
  failures: readonly unknown[],
  context: NativeSliceDisposalContext,
): Promise<void> {
  const allFailures = [...failures];
  try {
    await active;
  } catch (error: unknown) {
    const failure = nativeFailure(error, "native scheduler active drain failed");
    allFailures.push(failure);
    context.setRetainedFailures([...(context.getRetainedFailures() ?? []), failure]);
  }
  const activeLateFailures = context.lateFailures.splice(0);
  if (activeLateFailures.length > 0) {
    context.setRetainedFailures([...(context.getRetainedFailures() ?? []), ...activeLateFailures]);
    allFailures.push(...activeLateFailures);
  }
  try {
    await context.beforeSessionDispose?.();
  } catch (error: unknown) {
    const failure = nativeFailure(error, "native scheduler final output drain failed");
    allFailures.push(failure);
    context.recordLateFailure(failure);
  }
  allFailures.push(...context.disposeSession(), ...context.lateFailures);
  const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(allFailures));
  context.lateFailures.length = 0;
  if (error !== null) {
    context.failIdle(error, false);
    throw error;
  }
  context.resolveIdleIfReady(true);
}

export async function finishImmediateNativeSliceDispose(
  failures: readonly unknown[],
  context: NativeSliceDisposalContext,
): Promise<void> {
  const allFailures = [...failures];
  try {
    await context.beforeSessionDispose?.();
  } catch (error: unknown) {
    const failure = nativeFailure(error, "native scheduler final output drain failed");
    allFailures.push(failure);
    context.recordLateFailure(failure);
  }
  allFailures.push(...context.disposeSession(), ...context.lateFailures);
  context.lateFailures.length = 0;
  const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(allFailures));
  if (error !== null) {
    context.failIdle(error, false);
    throw error;
  }
  context.resolveIdleIfReady(true);
}

export function observeNativeSliceDispose(
  operation: Promise<void>,
  context: NativeSliceDisposalContext,
): void {
  const cached = context.getDisposeOperation() === operation;
  void operation.then(
    () => {
      context.setRetainedFailures(null);
      context.resolveIdleIfReady(true);
      return undefined;
    },
    (error: unknown) => {
      context.failIdle(nativeFailure(error, "native scheduler disposal failed"), false);
      const retainedFailures = context.getRetainedFailures();
      if (retainedFailures !== null) context.lateFailures.unshift(...retainedFailures);
      context.setRetainedFailures(null);
      if (cached && context.getDisposeOperation() === operation) context.setDisposeOperation(null);
      return undefined;
    },
  );
}

export function aggregateNativeSliceDisposeFailures(failures: readonly unknown[]): Error | null {
  if (failures.length === 0) return null;
  if (failures.length === 1) {
    const [failure] = failures;
    return isNativeError(failure)
      ? failure
      : new Error("native slice scheduler disposal failed", { cause: failure });
  }
  return new AggregateError(failures, "native slice scheduler disposal failed");
}

export function uniqueNativeSliceFailures(failures: readonly unknown[]): unknown[] {
  const unique: unknown[] = [];
  for (const failure of failures) if (!unique.includes(failure)) unique.push(failure);
  return unique;
}
