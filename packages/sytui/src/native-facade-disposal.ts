import { nativeError } from "./native-output-boundary.ts";

interface DetachedNativeFacadeResources {
  readonly routeBridge: NativeFacadeRouteBridge;
  readonly disposeOrchestrator?: () => Promise<void>;
  readonly disposeSource: () => void;
  readonly disposeReconciler: () => void;
  readonly disposeSession: () => void;
  readonly onError: (error: unknown) => void;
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
  readonly rejectPendingNativeInput: () => void;
  readonly abortPreparedRoot: (() => Promise<void>) | undefined;
  readonly clearPendingState: () => void;
  readonly tails: readonly (() => Promise<void>)[];
  readonly outputTail: () => Promise<void>;
  readonly disposeOrchestrator: () => Promise<void>;
  readonly detachDisposeResources: () => Promise<void>;
  readonly disposeFinalResources: (failures: unknown[]) => void;
  readonly outputFailure: () => unknown;
  readonly onError: (error: unknown) => void;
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

const DEFAULT_NATIVE_FACADE_ROUTE_TIMEOUT_MS = 50;
const MAX_NATIVE_FACADE_ROUTE_TIMEOUT_MS = 60_000;

const DEFAULT_ROUTE_SCHEDULER: NativeFacadeRouteScheduler = Object.freeze({
  schedule(timeoutMs: number): NativeFacadeRouteTimer {
    let resolveExpired: (() => void) | null = null;
    const expired = new Promise<void>((resolve) => {
      resolveExpired = resolve;
    });
    const timer = setTimeout(() => resolveExpired?.(), timeoutMs);
    return Object.freeze({
      expired,
      cancel: () => clearTimeout(timer),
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
    onError(error);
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
    onError(error);
  }
  try {
    timer.cancel();
  } catch (error: unknown) {
    onError(error);
    completed = false;
  }
  return completed;
}

export async function observeNativeFacadeCleanup(
  operation: () => Promise<void>,
  failures: unknown[],
  onError: (error: unknown) => void,
): Promise<void> {
  try {
    await operation();
  } catch (error: unknown) {
    failures.push(error);
    onError(error);
  }
}

export async function disposeNativeFacadeResources(
  options: NativeFacadeDisposalOptions,
): Promise<void> {
  const failures: unknown[] = [];
  options.rejectPendingNativeInput();
  options.routeBridge?.close();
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
  options.clearPendingState();
  for (const tail of options.tails) {
    await observeNativeFacadeCleanup(tail, failures, options.onError);
  }
  let routeUnsettled = false;
  if (options.routeBridge !== null) {
    routeUnsettled = !(await awaitNativeFacadeRoute(options.routeBridge, (error: unknown) => {
      failures.push(error);
      options.onError(error);
    }));
  }
  if (routeUnsettled) {
    await observeNativeFacadeCleanup(options.detachDisposeResources, failures, options.onError);
    options.setStarted(false);
    throwNativeFacadeDisposalFailures(failures);
    return;
  }
  await observeNativeFacadeCleanup(options.disposeOrchestrator, failures, options.onError);
  await observeNativeFacadeCleanup(options.outputTail, failures, options.onError);
  const outputFailure = options.outputFailure();
  if (outputFailure !== null && !failures.includes(outputFailure)) failures.push(outputFailure);
  await observeNativeFacadeCleanup(
    () => Promise.resolve().then(() => options.disposeFinalResources(failures)),
    failures,
    options.onError,
  );
  options.setStarted(false);
  throwNativeFacadeDisposalFailures(failures);
}

export function throwNativeFacadeDisposalFailures(failures: readonly unknown[]): void {
  if (failures.length === 1) throw nativeError(failures[0]);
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
    onError(error);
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

export function disposeNativeFacadeSession(
  session: NativeFacadeSession | null,
  onError: (error: unknown) => void,
): void {
  if (session === null) return;
  let disposed = false;
  try {
    disposed = session.isDisposed();
  } catch (error: unknown) {
    onError(error);
  }
  if (disposed) return;
  try {
    session.dispose();
  } catch (error: unknown) {
    onError(error);
  }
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
    release,
  } = resources;
  try {
    // A callback may never settle, but its rejection still needs an observer.
    // Do not capture the resource bundle in this promise: it is the quarantine
    // boundary for semantic callback state only.
    void routeBridge.whenSettled().catch(() => undefined);
  } catch (error: unknown) {
    onError(error);
  }
  try {
    release();
  } catch (error: unknown) {
    onError(error);
  }
  return (async (): Promise<void> => {
    try {
      await disposeOrchestrator?.();
    } catch (error: unknown) {
      onError(error);
    }
    for (const dispose of [disposeSource, disposeReconciler, disposeSession]) {
      try {
        dispose();
      } catch (error: unknown) {
        onError(error);
      }
    }
  })();
}
