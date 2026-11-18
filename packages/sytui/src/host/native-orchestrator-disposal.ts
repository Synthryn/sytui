import { isNativeError } from "../runtime/native-safe.ts";

export interface NativeOrchestratorRemainingDisposalContext {
  readonly sourceDisposed: boolean;
  readonly reconcilerDisposed: boolean;
  readonly callbackRegistryClosed: boolean;
  readonly disposeSource: () => void;
  readonly disposeReconciler: () => void;
  readonly closeCallbackRegistry: (() => void) | undefined;
  readonly markSourceDisposed: () => void;
  readonly markReconcilerDisposed: () => void;
  readonly markCallbackRegistryClosed: () => void;
  readonly recordError: (error: unknown) => void;
  readonly settleIdle: () => void;
  readonly clearAdmission: () => void;
  readonly clearRecoveryState: () => void;
}

export function aggregateDisposeFailures(failures: readonly unknown[]): Error | null {
  if (failures.length === 0) return null;
  if (failures.length === 1) {
    const [failure] = failures;
    return isNativeError(failure)
      ? failure
      : new Error("native orchestrator disposal failed", { cause: failure });
  }
  return new AggregateError(failures, "native orchestrator disposal failed");
}

export interface NativeOrchestratorDisposalContext extends NativeOrchestratorRemainingDisposalContext {
  readonly runOperation: Promise<void> | null;
  readonly disposeSlice: () => Promise<void>;
  readonly getDisposeOperation: () => Promise<void> | null;
  readonly setDisposeOperation: (operation: Promise<void> | null) => void;
}

export function disposeNativeOrchestratorRemaining(
  context: NativeOrchestratorRemainingDisposalContext,
): unknown[] {
  const failures: unknown[] = [];
  const disposals = [
    {
      done: context.sourceDisposed,
      dispose: context.disposeSource,
      mark: context.markSourceDisposed,
    },
    {
      done: context.reconcilerDisposed,
      dispose: context.disposeReconciler,
      mark: context.markReconcilerDisposed,
    },
    {
      done: context.callbackRegistryClosed,
      dispose: context.closeCallbackRegistry,
      mark: context.markCallbackRegistryClosed,
    },
  ];
  for (const disposal of disposals) {
    if (disposal.done || disposal.dispose === undefined) continue;
    try {
      disposal.dispose();
      disposal.mark();
    } catch (error: unknown) {
      failures.push(error);
      context.recordError(error);
    }
  }
  context.settleIdle();
  context.clearAdmission();
  context.clearRecoveryState();
  return failures;
}

export async function finishNativeOrchestratorDispose(
  initialFailures: readonly unknown[],
  context: NativeOrchestratorDisposalContext,
): Promise<void> {
  const failures: unknown[] = [...initialFailures];
  if (context.runOperation !== null) {
    try {
      await context.runOperation;
    } catch (error: unknown) {
      failures.push(error);
      context.recordError(error);
    }
  }
  try {
    await context.disposeSlice();
  } catch (error: unknown) {
    failures.push(error);
    context.recordError(error);
  }
  failures.push(...disposeNativeOrchestratorRemaining(context));
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "native orchestrator disposal failed");
}

export async function finishImmediateNativeOrchestratorDispose(
  sliceOperation: Promise<void>,
  initialFailures: readonly unknown[],
  recordError: (error: unknown) => void,
): Promise<void> {
  const failures: unknown[] = [...initialFailures];
  try {
    await sliceOperation;
  } catch (error: unknown) {
    failures.push(error);
    recordError(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "native orchestrator disposal failed");
}

export function observeNativeOrchestratorDispose(
  operation: Promise<void>,
  context: NativeOrchestratorDisposalContext,
): void {
  void operation.then(
    () => undefined,
    (error: unknown) => {
      context.recordError(error);
      if (context.getDisposeOperation() === operation) context.setDisposeOperation(null);
      return undefined;
    },
  );
}

/** Runs every release a failed constructor owes, then returns the error to throw: all failures, aggregated. */
export function rollbackNativeOrchestratorConstruction(
  error: unknown,
  releases: readonly (() => void)[],
): unknown {
  const failures: unknown[] = [error];
  for (const release of releases) {
    try {
      release();
    } catch (cleanupError: unknown) {
      failures.push(cleanupError);
    }
  }
  return aggregateDisposeFailures(failures) ?? error;
}
