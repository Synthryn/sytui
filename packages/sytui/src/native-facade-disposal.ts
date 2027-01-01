import { startTimer } from "./runtime/timers.ts";
import { disposeNativeSessionWithRetryAsync } from "./host/native-session-dispose.ts";
import type { NativeSessionHandle } from "./host/index.ts";
import { nativeFailure } from "./runtime/native-safe.ts";

export type NativeFacadeDisposalStatus = "idle" | "pending" | "complete" | "failed" | "uncertain";

const DISPOSAL_STATUSES = new WeakMap<object, NativeFacadeDisposalStatus>();

export function nativeFacadeDisposalStatus(owner: object): NativeFacadeDisposalStatus {
  return DISPOSAL_STATUSES.get(owner) ?? "idle";
}

export function setNativeFacadeDisposalStatus(
  owner: object,
  status: NativeFacadeDisposalStatus,
): void {
  DISPOSAL_STATUSES.set(owner, status);
}

interface DetachedNativeFacadeResources {
  readonly routeBridge: NativeFacadeRouteBridge;
  readonly disposeOrchestrator?: () => Promise<void>;
  readonly disposeSource: () => void;
  readonly disposeReconciler: () => void;
  readonly disposeSession: () => void | Promise<void>;
  readonly onError: (error: unknown) => void;
  readonly onFailure?: () => void;
  readonly onRouteSettled?: (error: unknown) => void;
  readonly release: () => void;
}

interface NativeFacadeRouteBridge {
  readonly whenClosed: () => Promise<void>;
  readonly whenSettled: () => Promise<void>;
}

interface NativeFacadeDisposalRouteBridge extends NativeFacadeRouteBridge {
  readonly close: () => void;
}

interface NativeFacadeDisposalInputHost {
  readonly stopNativeInputAdmissions?: () => Promise<void>;
}

interface NativeFacadeDisposalOptions {
  readonly routeBridge: NativeFacadeDisposalRouteBridge | null;
  readonly inputIngressHost: NativeFacadeDisposalInputHost | undefined;
  readonly releaseNativeMouseModeLease?: () => Promise<void>;
  readonly rejectPendingNativeInput: () => void;
  readonly abortPreparedRoot: (() => Promise<void>) | undefined;
  readonly clearPendingState: () => void;
  readonly tails: readonly (() => Promise<void>)[];
  readonly outputTail: () => Promise<void>;
  readonly disposeOrchestrator: () => Promise<void>;
  readonly detachDisposeResources: () => Promise<void>;
  readonly disposeFinalResources: (failures: unknown[]) => void | Promise<void>;
  readonly outputFailure: () => unknown;
  readonly onError: (error: unknown) => void;
  readonly onDisposalComplete?: () => void;
  readonly onDisposalFailed?: () => void;
  readonly onRouteUnsettled?: () => void;
  readonly setStarted: (started: boolean) => void;
}

interface NativeFacadeRouteTimer {
  readonly expired: Promise<void>;
  readonly cancel: () => void;
}

export interface NativeFacadeRouteScheduler {
  readonly schedule: (timeoutMs: number) => NativeFacadeRouteTimer;
}

export interface NativeFacadeRouteWaitOptions {
  readonly scheduler?: NativeFacadeRouteScheduler;
  readonly timeoutMs?: number;
}

interface NativeFacadeSession {
  readonly isDisposed: () => boolean;
  readonly dispose: () => void;
}

interface NativeFacadeDisposable {
  readonly dispose: () => void;
}

export interface NativeFacadeFinalResourceOptions {
  readonly clearFinalState: () => void;
  readonly reconciler: NativeFacadeDisposable | null;
  readonly orchestrator: object | null;
  readonly currentOrchestrator: () => object | null;
  readonly disposeReconciler: (reconciler: NativeFacadeDisposable) => void;
  readonly clearReconcilerIfCurrent: (reconciler: NativeFacadeDisposable) => void;
  readonly session: NativeFacadeSession | null;
  readonly disposeSession: (
    session: NativeFacadeSession,
    onError: (error: unknown) => void,
  ) => Promise<boolean>;
  readonly clearSessionIfCurrent: (session: NativeFacadeSession) => void;
  readonly releaseSessionLease: () => void;
  readonly recordError: (error: unknown) => void;
}

export async function disposeNativeFacadeFinalResources(
  options: NativeFacadeFinalResourceOptions,
  failures: unknown[],
): Promise<void> {
  options.clearFinalState();
  const { reconciler } = options;
  if (options.orchestrator === null && reconciler !== null) {
    try {
      options.disposeReconciler(reconciler);
      options.clearReconcilerIfCurrent(reconciler);
    } catch (error: unknown) {
      failures.push(error);
      options.recordError(error);
    }
  } else if (options.orchestrator !== null && options.currentOrchestrator() === null) {
    if (reconciler !== null) options.clearReconcilerIfCurrent(reconciler);
  }
  const { session } = options;
  if (session !== null) {
    const disposed = await options.disposeSession(session, (error: unknown) => {
      failures.push(error);
      options.recordError(error);
    });
    if (disposed) options.clearSessionIfCurrent(session);
    if (disposed) options.releaseSessionLease();
  } else {
    options.releaseSessionLease();
  }
}

const DEFAULT_NATIVE_FACADE_ROUTE_TIMEOUT_MS = 50;
const MAX_NATIVE_FACADE_ROUTE_TIMEOUT_MS = 60_000;

const DEFAULT_ROUTE_SCHEDULER: NativeFacadeRouteScheduler = Object.freeze({
  schedule(timeoutMs: number): NativeFacadeRouteTimer {
    const { promise: expired, resolve } = Promise.withResolvers<void>();
    const timer = startTimer(resolve, timeoutMs);
    return Object.freeze({
      expired,
      cancel: () => timer.cancel(),
    });
  },
});

function routeTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_NATIVE_FACADE_ROUTE_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > MAX_NATIVE_FACADE_ROUTE_TIMEOUT_MS
  ) {
    throw new RangeError(
      `native facade route timeout must be between 1 and ${MAX_NATIVE_FACADE_ROUTE_TIMEOUT_MS}ms`,
    );
  }
  return timeout;
}

function routeTimeoutError(phase: "close" | "settlement", timeoutMs: number): Error {
  return new Error(
    `native facade route ${phase} exceeded ${timeoutMs}ms; callback completion is uncertain`,
  );
}

async function awaitNativeFacadeRoutePhase(
  operation: () => Promise<void>,
  phase: "close" | "settlement",
  timeoutMs: number,
  scheduler: NativeFacadeRouteScheduler,
  onError: (error: unknown) => void,
): Promise<boolean> {
  let timer: NativeFacadeRouteTimer;
  try {
    timer = scheduler.schedule(timeoutMs);
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade route scheduling failed");
    return false;
  }
  let completed = false;
  try {
    await Promise.race([
      Promise.resolve().then(operation),
      timer.expired.then(() => {
        throw routeTimeoutError(phase, timeoutMs);
      }),
    ]);
    completed = true;
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade route callback failed");
  }
  try {
    timer.cancel();
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade route timer cancellation failed");
    completed = false;
  }
  return completed;
}

async function observeNativeFacadeCleanup(
  operation: () => Promise<void>,
  failures: unknown[],
  onError: (error: unknown) => void,
): Promise<void> {
  try {
    await operation();
  } catch (error: unknown) {
    recordNativeFacadeFailure(failures, onError, error, "native facade cleanup operation failed");
  }
}

export async function disposeNativeFacadeResources(
  options: NativeFacadeDisposalOptions,
): Promise<void> {
  const failures: unknown[] = [];
  runNativeFacadeCleanup(
    options.rejectPendingNativeInput,
    failures,
    options.onError,
    "native facade pending input rejection failed",
  );
  if (options.routeBridge !== null) {
    runNativeFacadeCleanup(
      () => options.routeBridge?.close(),
      failures,
      options.onError,
      "native facade route close failed",
    );
  }
  await observeNativeFacadeCleanup(
    async () => {
      await options.inputIngressHost?.stopNativeInputAdmissions?.();
    },
    failures,
    options.onError,
  );
  if (options.abortPreparedRoot !== undefined) {
    await observeNativeFacadeCleanup(options.abortPreparedRoot, failures, options.onError);
  }
  runNativeFacadeCleanup(
    options.clearPendingState,
    failures,
    options.onError,
    "native facade pending state cleanup failed",
  );
  for (const tail of options.tails) {
    await observeNativeFacadeCleanup(tail, failures, options.onError);
  }
  let routeUnsettled = false;
  if (options.routeBridge !== null) {
    routeUnsettled = !(await awaitNativeFacadeRoute(options.routeBridge, (error: unknown) => {
      recordNativeFacadeFailure(
        failures,
        options.onError,
        error,
        "native facade route completion failed",
      );
    }));
  }
  if (options.releaseNativeMouseModeLease !== undefined) {
    await observeNativeFacadeCleanup(
      options.releaseNativeMouseModeLease,
      failures,
      options.onError,
    );
  }
  if (routeUnsettled) {
    options.onRouteUnsettled?.();
    await observeNativeFacadeCleanup(options.detachDisposeResources, failures, options.onError);
    runNativeFacadeCleanup(
      () => options.setStarted(false),
      failures,
      options.onError,
      "native facade started-state cleanup failed",
    );
    throwNativeFacadeDisposalFailures(failures);
    return;
  }
  await observeNativeFacadeCleanup(options.disposeOrchestrator, failures, options.onError);
  await observeNativeFacadeCleanup(options.outputTail, failures, options.onError);
  let outputFailure: unknown = null;
  try {
    outputFailure = options.outputFailure();
  } catch (error: unknown) {
    recordNativeFacadeFailure(
      failures,
      options.onError,
      error,
      "native facade output failure inspection failed",
    );
  }
  if (outputFailure !== null && !failures.includes(outputFailure)) failures.push(outputFailure);
  await observeNativeFacadeCleanup(
    () => Promise.resolve().then(() => options.disposeFinalResources(failures)),
    failures,
    options.onError,
  );
  runNativeFacadeCleanup(
    () => options.setStarted(false),
    failures,
    options.onError,
    "native facade started-state cleanup failed",
  );
  if (failures.length === 0) options.onDisposalComplete?.();
  else options.onDisposalFailed?.();
  throwNativeFacadeDisposalFailures(failures);
}

function runNativeFacadeCleanup(
  operation: () => void,
  failures: unknown[],
  onError: (error: unknown) => void,
  fallback: string,
): void {
  try {
    operation();
  } catch (error: unknown) {
    recordNativeFacadeFailure(failures, onError, error, fallback);
  }
}

function recordNativeFacadeFailure(
  failures: unknown[],
  onError: (error: unknown) => void,
  error: unknown,
  fallback: string,
): void {
  const failure = nativeFailure(error, fallback);
  failures.push(failure);
  reportNativeFacadeError(onError, failure, "native facade cleanup error reporting failed");
}

function reportNativeFacadeError(
  onError: (error: unknown) => void,
  error: unknown,
  fallback: string,
): void {
  try {
    onError(nativeFailure(error, fallback));
  } catch {
    // Error observers cannot prevent the remaining disposal phases.
  }
}

function throwNativeFacadeDisposalFailures(failures: readonly unknown[]): void {
  if (failures.length === 1) throw nativeFailure(failures[0]);
  if (failures.length > 1) throw new AggregateError(failures, "native facade disposal failed");
}

export async function awaitNativeFacadeRoute(
  routeBridge: NativeFacadeRouteBridge,
  onError: (error: unknown) => void,
  options: NativeFacadeRouteWaitOptions = {},
): Promise<boolean> {
  let timeoutMs: number;
  try {
    timeoutMs = routeTimeout(options.timeoutMs);
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade route timeout is invalid");
    return false;
  }
  const scheduler = options.scheduler ?? DEFAULT_ROUTE_SCHEDULER;
  if (
    !(await awaitNativeFacadeRoutePhase(
      () => routeBridge.whenClosed(),
      "close",
      timeoutMs,
      scheduler,
      onError,
    ))
  ) {
    return false;
  }
  return awaitNativeFacadeRoutePhase(
    () => routeBridge.whenSettled(),
    "settlement",
    timeoutMs,
    scheduler,
    onError,
  );
}

/** Ends the wait for the terminal's first answer. */
export function releaseWaitingStart(session: Pick<NativeSessionHandle, "signal"> | null): void {
  try {
    session?.signal?.("terminate");
  } catch {
    // The wait then ends by its own limit. The close goes on: it has the terminal to restore.
  }
}

/** Disposes the session without blocking between attempts, and says whether it is gone. */
export async function disposeNativeFacadeSession(
  session: NativeFacadeSession | null,
  onError: (error: unknown) => void,
): Promise<boolean> {
  if (session === null) return true;
  let disposed = false;
  try {
    disposed = session.isDisposed();
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade session state inspection failed");
  }
  if (disposed) return true;
  try {
    await disposeNativeSessionWithRetryAsync(session);
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade session disposal failed");
    try {
      disposed = session.isDisposed();
    } catch (stateError: unknown) {
      reportNativeFacadeError(
        onError,
        stateError,
        "native facade session state inspection failed after disposal",
      );
    }
    return disposed;
  }
  try {
    disposed = session.isDisposed();
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade session state inspection failed");
    return false;
  }
  if (!disposed) {
    reportNativeFacadeError(
      onError,
      new Error("native facade session remained active after disposal"),
      "native facade session disposal did not complete",
    );
  }
  return disposed;
}

/**
 * Dispose native resources independently of an uncancellable route callback.
 * The settlement observer retains only the callback-owned route state.
 */
export function detachNativeFacadeResources(
  resources: DetachedNativeFacadeResources,
): Promise<void> {
  const {
    routeBridge,
    disposeOrchestrator,
    disposeSource,
    disposeReconciler,
    disposeSession,
    onError,
    onFailure,
    onRouteSettled,
    release,
  } = resources;
  const notifyFailure = (): void => notifyDetachedFailure(onFailure, onError);
  const notifyRouteSettled = (error: unknown): void => {
    try {
      onRouteSettled?.(error);
    } catch (observerError: unknown) {
      notifyFailure();
      reportNativeFacadeError(onError, observerError, "native facade route observer failed");
    }
  };
  try {
    // A callback may never settle, but its rejection still needs an observer.
    // Do not capture the resource bundle in this promise: it is the quarantine
    // boundary for semantic callback state only.
    const routeSettlement = routeBridge.whenSettled();
    void routeSettlement.then(
      () => {
        notifyRouteSettled(null);
        return undefined;
      },
      (error: unknown) => {
        notifyRouteSettled(error);
        return undefined;
      },
    );
  } catch (error: unknown) {
    notifyFailure();
    reportNativeFacadeError(onError, error, "native facade route observer failed");
  }
  try {
    release();
  } catch (error: unknown) {
    notifyFailure();
    reportNativeFacadeError(onError, error, "native facade detached release failed");
  }
  return (async (): Promise<void> => {
    try {
      await disposeOrchestrator?.();
    } catch (error: unknown) {
      notifyFailure();
      reportNativeFacadeError(onError, error, "native facade orchestrator disposal failed");
    }
    const disposals: readonly (() => void | Promise<void>)[] = [
      disposeSource,
      disposeReconciler,
      disposeSession,
    ];
    for (const dispose of disposals) {
      try {
        await dispose();
      } catch (error: unknown) {
        notifyFailure();
        reportNativeFacadeError(onError, error, "native facade detached resource disposal failed");
      }
    }
  })();
}

function notifyDetachedFailure(
  onFailure: DetachedNativeFacadeResources["onFailure"],
  onError: (error: unknown) => void,
): void {
  try {
    onFailure?.();
  } catch (error: unknown) {
    reportNativeFacadeError(onError, error, "native facade detached failure observer failed");
  }
}
