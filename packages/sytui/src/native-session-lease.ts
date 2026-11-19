import type { NativeSessionHandle } from "./host/index.ts";
import { SytuiAppError } from "./errors.ts";

const ACTIVE_SESSION_LEASES = new WeakMap<object, object>();
const DEFERRED_SESSION_OWNERS = new WeakMap<object, object>();
const LEASE_RUNTIMES = new WeakMap<
  object,
  Readonly<{
    readonly release: () => void;
    readonly waitForHostClose: boolean;
    readonly waitForSessionDispose: boolean;
    readonly session: Pick<NativeSessionHandle, "isDisposed"> | null;
  }>
>();

function isSessionDisposed(session: Pick<NativeSessionHandle, "isDisposed"> | null): boolean {
  if (session === null) return false;
  try {
    return session.isDisposed();
  } catch {
    // An unreadable session state is treated as not disposed so teardown still runs.
    return false;
  }
}

/** Atomically reserve one native session for one live facade. */
export function acquireNativeSessionLease(session: NativeSessionHandle): () => void {
  const currentOwner = ACTIVE_SESSION_LEASES.get(session);
  if (currentOwner !== undefined) {
    const deferredOwner = DEFERRED_SESSION_OWNERS.get(session);
    const runtime = deferredOwner === undefined ? undefined : LEASE_RUNTIMES.get(deferredOwner);
    const retired =
      deferredOwner !== undefined &&
      runtime !== undefined &&
      runtime.waitForSessionDispose &&
      isSessionDisposed(runtime.session) &&
      (!runtime.waitForHostClose || HOST_CLOSED.has(deferredOwner));
    if (retired && runtime !== undefined && deferredOwner !== undefined) {
      ACTIVE_SESSION_LEASES.delete(session);
      DEFERRED_SESSION_OWNERS.delete(session);
      LEASE_RUNTIMES.delete(deferredOwner);
      runtime.release();
    } else {
      throw new SytuiAppError({
        code: "SYTUI_APP_INVALID_STATE",
        message: "native session is already attached to another application",
        remedy: "close the existing application before reusing its native session",
      });
    }
  }
  const owner = Object.freeze({});
  ACTIVE_SESSION_LEASES.set(session, owner);
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    if (ACTIVE_SESSION_LEASES.get(session) === owner) ACTIVE_SESSION_LEASES.delete(session);
  };
}

export function establishNativeSessionLease(
  session: NativeSessionHandle,
  setLease: (release: () => void, session: NativeSessionHandle) => void,
  onLease: ((session: NativeSessionHandle) => void) | undefined,
  onFailure: (() => void) | undefined,
): void {
  let release: (() => void) | null = null;
  try {
    const acquired = acquireNativeSessionLease(session);
    release = acquired;
    setLease(acquired, session);
    onLease?.(session);
  } catch (cause: unknown) {
    release?.();
    try {
      onFailure?.();
    } catch (cleanupCause: unknown) {
      throw new AggregateError([cause, cleanupCause], "native session lease setup failed", {
        cause: cleanupCause,
      });
    }
    throw cause;
  }
}

export function registerNativeSessionLease(
  owner: object,
  release: () => void,
  waitForHostClose: boolean,
  session: Pick<NativeSessionHandle, "isDisposed"> | null = null,
): void {
  LEASE_RUNTIMES.set(
    owner,
    Object.freeze({
      release,
      session,
      waitForHostClose,
      waitForSessionDispose: session !== null,
    }),
  );
  if (session !== null) DEFERRED_SESSION_OWNERS.set(session, owner);
}

/** Defer a detached lease until its native session has actually disposed. */
export function deferNativeSessionLeaseUntilDisposed(
  owner: object,
  session: Pick<NativeSessionHandle, "isDisposed"> | null,
): void {
  const runtime = LEASE_RUNTIMES.get(owner);
  if (runtime === undefined || session === null) return;
  LEASE_RUNTIMES.set(
    owner,
    Object.freeze({
      ...runtime,
      session,
      waitForSessionDispose: true,
    }),
  );
  DEFERRED_SESSION_OWNERS.set(session, owner);
}

export function hasNativeSessionLease(owner: object): boolean {
  return LEASE_RUNTIMES.has(owner);
}

export function releaseNativeSessionLease(owner: object): void {
  const runtime = LEASE_RUNTIMES.get(owner);
  if (runtime === undefined) return;
  if (runtime.waitForHostClose && !HOST_CLOSED.has(owner)) return;
  if (runtime.waitForSessionDispose && !isSessionDisposed(runtime.session)) return;
  LEASE_RUNTIMES.delete(owner);
  if (runtime.session !== null && DEFERRED_SESSION_OWNERS.get(runtime.session) === owner) {
    DEFERRED_SESSION_OWNERS.delete(runtime.session);
  }
  runtime.release();
}

const HOST_CLOSED = new WeakSet<object>();

export function markNativeSessionHostClosed(owner: object): void {
  HOST_CLOSED.add(owner);
  releaseNativeSessionLease(owner);
}

/** Whether the native session reports its mouse mode as confirmed restored; an unreadable status is "not confirmed". */
export function nativeMouseModeRestoreConfirmed(session: NativeSessionHandle | null): boolean {
  if (session === null) return false;
  try {
    return session.mouseModeRestoreStatus?.call(session) === "ConfirmedRestored";
  } catch {
    // An unreadable status is "not confirmed".
    return false;
  }
}
