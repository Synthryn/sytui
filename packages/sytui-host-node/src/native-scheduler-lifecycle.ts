import { disposeNativeSessionWithRetry } from "./native-session-dispose.ts";
import type { NativeSliceDrainReport } from "./native-scheduler-validation.ts";
import type { NativeSessionHandle } from "./native.ts";
import { isNativeError, nativeFailure } from "./native-safe.ts";
import type { NativeSliceSchedulerState } from "./native-scheduler-state.ts";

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
    disposeNativeSessionWithRetry(session);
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

/** Owns idle barriers, terminal failure shutdown, and native session disposal. */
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
    const idlePromise = new Promise<void>((resolve, reject) => {
      this.#state.resolveIdle = resolve;
      this.#state.rejectIdle = reject;
    });
    this.#state.idle = idlePromise;
    this.resolveIdleIfReady();
    return idlePromise;
  }

  dispose(): void {
    if (this.#state.disposeOperation !== null) return;
    const context = this.disposalContext();
    this.#state.closed = true;
    this.#state.wakePending = false;
    this.#state.pendingAdmissions.clear();
    this.#state.recoveryLineage.clear();
    const retainedFailures = this.#state.lateFailures.splice(0);
    this.#state.disposeRetainedFailures = retainedFailures;
    const failures = this.clearWakeHandler();
    const active = this.#state.active;
    if (active === null) {
      if (this.#state.beforeSessionDispose !== undefined) {
        const operation = finishImmediateNativeSliceDispose(
          [...retainedFailures, ...failures],
          context,
        );
        this.#state.disposeOperation = operation;
        observeNativeSliceDispose(operation, context);
        void operation.catch((cause: unknown) => {
          this.#state.lastError = nativeFailure(cause, "native scheduler disposal failed");
          if (this.#state.disposeOperation === operation) this.#state.disposeOperation = null;
        });
        return;
      }
      failures.push(...retainedFailures, ...this.disposeSession(), ...this.#state.lateFailures);
      const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(failures));
      this.#state.lateFailures.length = 0;
      const operation = error === null ? Promise.resolve() : Promise.reject(error);
      if (error === null) {
        this.#state.disposeOperation = operation;
        observeNativeSliceDispose(operation, context);
      } else {
        observeNativeSliceDispose(operation, context);
        void operation.catch((cause: unknown) => {
          this.#state.lastError = nativeFailure(cause, "native scheduler disposal failed");
        });
      }
      if (error !== null) throw error;
      return;
    }
    const operation = finishNativeSliceDispose(active, failures, context);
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
    const context = this.disposalContext();
    this.#state.closed = true;
    this.#state.wakePending = false;
    this.#state.pendingAdmissions.clear();
    this.#state.recoveryLineage.clear();
    const retainedFailures = this.#state.lateFailures.splice(0);
    this.#state.disposeRetainedFailures = retainedFailures;
    const failures = this.clearWakeHandler();
    failures.push(...retainedFailures, ...this.disposeSession(), ...this.#state.lateFailures);
    const error = aggregateNativeSliceDisposeFailures(uniqueNativeSliceFailures(failures));
    this.#state.lateFailures.length = 0;
    const operation = error === null ? Promise.resolve() : Promise.reject(error);
    if (error === null) {
      this.#state.disposeOperation = operation;
      observeNativeSliceDispose(operation, context);
    } else {
      observeNativeSliceDispose(operation, context);
      void operation.catch((cause: unknown) => {
        this.#state.lastError = cause;
      });
    }
    if (error !== null) throw error;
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

  private disposeSession(): unknown[] {
    if (this.#state.sessionOwnership === "caller") {
      this.#state.sessionDisposed = true;
      return [];
    }
    return disposeNativeSliceSession(
      this.#state.session,
      this.#state.sessionDisposed,
      () => {
        this.#state.sessionDisposed = true;
      },
      (error) => this.#state.recordLateFailure(error),
    );
  }

  private clearWakeHandler(): unknown[] {
    const failures: unknown[] = [];
    if (!this.#state.wakeHandlerCleared) {
      try {
        this.#state.session.setWakeHandler(null);
        this.#state.wakeHandlerCleared = true;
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
      disposeSession: () => this.disposeSession(),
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
    return (
      this.#state.active === null &&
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
  }
}
