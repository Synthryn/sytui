import {
  disposeNativeSessionWithRetry,
  disposeNativeSessionWithRetryAsync,
} from "./native-session-dispose.ts";
import type { NativeSliceDrainReport } from "./native-scheduler-validation.ts";
import type { NativeSessionHandle } from "./native.ts";
import { isNativeError, nativeFailure } from "../runtime/native-safe.ts";
import type { NativeSliceSchedulerState } from "./native-scheduler-state.ts";

export interface NativeSliceDisposalContext {
  readonly beforeSessionDispose: (() => void | Promise<void>) | undefined;
  readonly disposeSession: () => Promise<unknown[]>;
  readonly lateFailures: unknown[];
  readonly recordLateFailure: (error: unknown) => void;
  readonly getDisposeOperation: () => Promise<void> | null;
  readonly setDisposeOperation: (operation: Promise<void> | null) => void;
  readonly getRetainedFailures: () => readonly unknown[] | null;
  readonly setRetainedFailures: (failures: readonly unknown[] | null) => void;
  readonly failIdle: (error: unknown, retainForDisposal?: boolean) => void;
  readonly resolveIdleIfReady: (disposed?: boolean) => void;
}

interface SliceSessionDisposal {
  readonly session: NativeSessionHandle;
  readonly markDisposed: () => void;
  readonly recordLateFailure: (error: unknown) => void;
}

function sliceSessionAlreadyDisposed({ session, markDisposed }: SliceSessionDisposal): boolean {
  try {
    if (!session.isDisposed()) return false;
  } catch {
    // The disposal attempt remains the source of truth when a native binding cannot report its
    // current state.
    return false;
  }
  markDisposed();
  return true;
}

/** The failures of a finished disposal; `thrown` holds what it threw. */
function sliceSessionFailures(
  { session, markDisposed, recordLateFailure }: SliceSessionDisposal,
  thrown: readonly unknown[],
): unknown[] {
  const failures: unknown[] = [];
  const record = (error: unknown, message: string): void => {
    const failure = nativeFailure(error, message);
    failures.push(failure);
    recordLateFailure(failure);
  };
  for (const error of thrown) record(error, "native scheduler session disposal failed");
  try {
    if (session.isDisposed()) markDisposed();
    else if (thrown.length === 0) {
      record(
        new Error("native scheduler session remained active after disposal"),
        "native scheduler session disposal did not complete",
      );
    }
  } catch (error: unknown) {
    record(error, "native scheduler session state inspection failed after disposal");
  }
  return failures;
}

function disposeSliceSession(disposal: SliceSessionDisposal): unknown[] {
  if (sliceSessionAlreadyDisposed(disposal)) return [];
  try {
    disposeNativeSessionWithRetry(disposal.session);
  } catch (error: unknown) {
    return sliceSessionFailures(disposal, [error]);
  }
  return sliceSessionFailures(disposal, []);
}

async function disposeSliceSessionAsync(disposal: SliceSessionDisposal): Promise<unknown[]> {
  if (sliceSessionAlreadyDisposed(disposal)) return [];
  try {
    await disposeNativeSessionWithRetryAsync(disposal.session);
  } catch (error: unknown) {
    return sliceSessionFailures(disposal, [error]);
  }
  return sliceSessionFailures(disposal, []);
}

async function finishNativeSliceDispose(
  active: Promise<NativeSliceDrainReport> | null,
  failures: readonly unknown[],
  context: NativeSliceDisposalContext,
): Promise<void> {
  const allFailures = [...failures];
  if (active !== null) {
    try {
      await active;
    } catch (error: unknown) {
      const failure = nativeFailure(error, "native scheduler active drain failed");
      allFailures.push(failure);
      context.setRetainedFailures([...(context.getRetainedFailures() ?? []), failure]);
    }
    const activeLateFailures = context.lateFailures.splice(0);
    if (activeLateFailures.length > 0) {
      context.setRetainedFailures([
        ...(context.getRetainedFailures() ?? []),
        ...activeLateFailures,
      ]);
      allFailures.push(...activeLateFailures);
    }
  }
  try {
    await context.beforeSessionDispose?.();
  } catch (error: unknown) {
    const failure = nativeFailure(error, "native scheduler final output drain failed");
    allFailures.push(failure);
    context.recordLateFailure(failure);
  }
  const sessionFailures = await context.disposeSession();
  allFailures.push(...sessionFailures, ...context.lateFailures);
  const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(allFailures));
  context.lateFailures.length = 0;
  if (error !== null) {
    context.failIdle(error, false);
    throw error;
  }
  context.resolveIdleIfReady(true);
}

function observeNativeSliceDispose(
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

function aggregateNativeSliceDisposeFailures(failures: readonly unknown[]): Error | null {
  if (failures.length === 0) return null;
  if (failures.length === 1) {
    const [failure] = failures;
    return isNativeError(failure)
      ? failure
      : new Error("native slice scheduler disposal failed", { cause: failure });
  }
  return new AggregateError(failures, "native slice scheduler disposal failed");
}

function uniqueNativeSliceFailures(failures: readonly unknown[]): unknown[] {
  const unique: unknown[] = [];
  for (const failure of failures) if (!unique.includes(failure)) unique.push(failure);
  return unique;
}

export class NativeSliceSchedulerLifecycle {
  readonly #state: NativeSliceSchedulerState;

  constructor(state: NativeSliceSchedulerState) {
    this.#state = state;
  }

  waitForIdle(): Promise<void> {
    if (this.#state.idleFailed) return Promise.reject(this.#state.idleFailure);
    if (this.#state.disposeOperation !== null) return this.#state.disposeOperation;
    let idle = false;
    try {
      idle = this.#state.closed || this.isNativeIdle();
    } catch (error: unknown) {
      const failure = nativeFailure(error, "native scheduler idle inspection failed");
      this.failIdle(failure);
      return Promise.reject(failure);
    }
    if (idle) return Promise.resolve();
    if (this.#state.idle !== null) return this.#state.idle;
    const deferred = Promise.withResolvers<void>();
    this.#state.resolveIdle = deferred.resolve;
    this.#state.rejectIdle = deferred.reject;
    this.#state.idle = deferred.promise;
    this.resolveIdleIfReady();
    return deferred.promise;
  }

  dispose(): void {
    if (this.#state.disposeOperation !== null) return;
    const { context, retainedFailures, failures } = this.close();
    const active = this.#state.active;
    if (active === null && this.#state.beforeSessionDispose === undefined) {
      this.disposeNow([...failures, ...retainedFailures], context);
      return;
    }
    const operation = finishNativeSliceDispose(
      active,
      active === null ? [...retainedFailures, ...failures] : failures,
      context,
    );
    this.#state.disposeOperation = operation;
    observeNativeSliceDispose(operation, context);
    void operation.catch((cause: unknown) => {
      this.#state.lastError = nativeFailure(cause, "native scheduler disposal failed");
      if (this.#state.disposeOperation === operation) this.#state.disposeOperation = null;
    });
  }

  /** Rolls back ownership acquired during orchestrator construction. */
  disposeForRollback(): void {
    if (this.#state.disposeOperation !== null) return;
    const { context, retainedFailures, failures } = this.close();
    this.disposeNow([...failures, ...retainedFailures], context);
  }

  private close(): {
    context: NativeSliceDisposalContext;
    retainedFailures: unknown[];
    failures: unknown[];
  } {
    const context = this.disposalContext();
    this.#state.closed = true;
    this.#state.endTurn();
    this.#state.wakePending = false;
    this.#state.pendingAdmissions.clear();
    this.#state.recoveryLineage.clear();
    const retainedFailures = this.#state.lateFailures.splice(0);
    this.#state.disposeRetainedFailures = retainedFailures;
    return { context, retainedFailures, failures: this.clearWakeHandler() };
  }

  private disposeNow(failures: unknown[], context: NativeSliceDisposalContext): void {
    const session = this.ownedSession();
    if (session !== null) failures.push(...disposeSliceSession(session));
    failures.push(...this.#state.lateFailures);
    const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(failures));
    this.#state.lateFailures.length = 0;
    if (error === null) {
      const operation = Promise.resolve();
      this.#state.disposeOperation = operation;
      observeNativeSliceDispose(operation, context);
      return;
    }
    const operation = Promise.reject(error);
    observeNativeSliceDispose(operation, context);
    void operation.catch((cause: unknown) => {
      this.#state.lastError = nativeFailure(cause, "native scheduler disposal failed");
    });
    throw error;
  }

  disposeAsync(): Promise<void> {
    if (this.#state.disposeOperation === null) {
      try {
        this.dispose();
      } catch (error: unknown) {
        return Promise.reject(error);
      }
    }
    return this.#state.disposeOperation ?? Promise.resolve();
  }

  failTerminal(error: unknown): void {
    const failure = nativeFailure(error, "native scheduler entered a terminal failure");
    this.failIdle(failure);
    if (!this.#state.terminalFailureNotified) {
      this.#state.terminalFailureNotified = true;
      try {
        this.#state.onTerminalFailure?.(failure);
      } catch (notificationError: unknown) {
        this.#state.recordLateFailure(
          nativeFailure(notificationError, "native terminal failure notification failed"),
        );
      }
    }
    if (this.#state.closed || this.#state.terminalDisposalScheduled) return;
    this.#state.closed = true;
    this.#state.wakePending = false;
    this.#state.terminalDisposalScheduled = true;
    queueMicrotask(() => this.disposeAfterTerminalFailure());
  }

  private disposeAfterTerminalFailure(): void {
    if (this.#state.disposeOperation !== null) {
      this.#state.terminalDisposalScheduled = false;
      return;
    }
    const active = this.#state.active;
    if (active !== null) {
      void active.then(
        () => queueMicrotask(() => this.disposeAfterTerminalFailure()),
        () => queueMicrotask(() => this.disposeAfterTerminalFailure()),
      );
      return;
    }
    this.#state.terminalDisposalScheduled = false;
    try {
      this.dispose();
    } catch (failure: unknown) {
      const normalized = nativeFailure(failure, "native scheduler disposal failed");
      this.#state.lastError = normalized;
      this.failIdle(normalized);
    }
  }

  /** The session still to dispose; null when the caller owns it or it is gone. */
  private ownedSession(): SliceSessionDisposal | null {
    if (this.#state.sessionOwnership === "caller") this.#state.sessionDisposed = true;
    if (this.#state.sessionDisposed) return null;
    return {
      session: this.#state.session,
      markDisposed: () => {
        this.#state.sessionDisposed = true;
      },
      recordLateFailure: (error) => this.#state.recordLateFailure(error),
    };
  }

  private clearWakeHandler(): unknown[] {
    const failures: unknown[] = [];
    if (!this.#state.wakeHandlerCleared) {
      try {
        this.#state.session.setWakeHandler(null);
        this.#state.wakeHandlerCleared = true;
        this.#state.releaseProcessHold?.();
      } catch (error: unknown) {
        const failure = nativeFailure(error, "native scheduler wake handler cleanup failed");
        failures.push(failure);
        this.#state.recordLateFailure(failure);
      }
    }
    return failures;
  }

  private disposalContext(): NativeSliceDisposalContext {
    return {
      beforeSessionDispose: this.#state.beforeSessionDispose,
      disposeSession: async () => {
        const session = this.ownedSession();
        return session === null ? [] : disposeSliceSessionAsync(session);
      },
      lateFailures: this.#state.lateFailures,
      recordLateFailure: (error) => this.#state.recordLateFailure(error),
      getDisposeOperation: () => this.#state.disposeOperation,
      setDisposeOperation: (operation) => {
        this.#state.disposeOperation = operation;
      },
      getRetainedFailures: () => this.#state.disposeRetainedFailures,
      setRetainedFailures: (failures) => {
        this.#state.disposeRetainedFailures = failures;
      },
      failIdle: (error, retainForDisposal) => this.failIdle(error, retainForDisposal),
      resolveIdleIfReady: (disposed) => this.resolveIdleIfReady(disposed),
    };
  }

  private isNativeIdle(): boolean {
    if (this.#state.active !== null) return false;
    // A disposed session never wakes the scheduler again, so nothing is left to wait for.
    if (this.#state.session.isDisposed()) return true;
    return (
      !this.#state.wakePending &&
      this.#state.followupScheduled === null &&
      this.#state.session.pendingEvents() === 0 &&
      this.#state.session.pendingInputEvents() === 0
    );
  }

  resolveIdleIfReady(disposed = false): void {
    if (this.#state.idle === null) return;
    if (!disposed) {
      if (this.#state.closed) return;
      let idle = false;
      try {
        idle = this.isNativeIdle();
      } catch (error: unknown) {
        this.failIdle(nativeFailure(error, "native scheduler idle inspection failed"));
        return;
      }
      if (!idle) return;
    }
    const resolve = this.#state.resolveIdle;
    this.#state.idle = null;
    this.#state.resolveIdle = null;
    this.#state.rejectIdle = null;
    resolve?.();
  }

  failIdle(error: unknown, retainForDisposal = true): void {
    const failure = nativeFailure(error, "native scheduler idle failure");
    this.#state.lastError ??= failure;
    if (retainForDisposal) this.#state.recordLateFailure(failure);
    if (!this.#state.idleFailed) {
      this.#state.idleFailed = true;
      this.#state.idleFailure = failure;
    }
    const reject = this.#state.rejectIdle;
    this.#state.idle = null;
    this.#state.resolveIdle = null;
    this.#state.rejectIdle = null;
    reject?.(this.#state.idleFailure);
    this.#state.endTurn();
  }
}
