import type { NativeSessionHandle } from "@sytui/host-node";
import { SytuiAppError } from "./errors.ts";

const ACTIVE_SESSION_LEASES = new WeakMap<object, object>();
const DEFERRED_SESSION_OWNERS = new WeakMap<object, object>();
const SESSION_LEASE_RECHECKS = new WeakMap<
  object,
  { timer: ReturnType<typeof setTimeout> | null }
>();
const SESSION_LEASE_RECHECK_DELAY_MS = 10;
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
    return false;
  }
}

function cancelSessionLeaseRecheck(owner: object): void {
  const recheck = SESSION_LEASE_RECHECKS.get(owner);
  if (recheck === undefined) return;
  if (recheck.timer !== null) clearTimeout(recheck.timer);
  SESSION_LEASE_RECHECKS.delete(owner);
}

function scheduleSessionLeaseRecheck(owner: object): void {
  if (SESSION_LEASE_RECHECKS.has(owner)) return;
  const recheck = { timer: null as ReturnType<typeof setTimeout> | null };
  SESSION_LEASE_RECHECKS.set(owner, recheck);
  const check = (): void => {
    recheck.timer = null;
    if (LEASE_RUNTIMES.get(owner) === undefined) {
      cancelSessionLeaseRecheck(owner);
      return;
    }
    releaseNativeSessionLease(owner);
    if (LEASE_RUNTIMES.get(owner) === undefined) return;
    recheck.timer = setTimeout(check, SESSION_LEASE_RECHECK_DELAY_MS);
    unrefSessionLeaseTimer(recheck.timer);
  };
  queueMicrotask(check);
}

function unrefSessionLeaseTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer !== "object" || timer === null || !("unref" in timer)) return;
  if (typeof timer.unref === "function") timer.unref();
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
      cancelSessionLeaseRecheck(deferredOwner);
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
  if (session !== null && HOST_CLOSED.has(owner)) scheduleSessionLeaseRecheck(owner);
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
  if (HOST_CLOSED.has(owner)) scheduleSessionLeaseRecheck(owner);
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
  cancelSessionLeaseRecheck(owner);
  if (runtime.session !== null && DEFERRED_SESSION_OWNERS.get(runtime.session) === owner) {
    DEFERRED_SESSION_OWNERS.delete(runtime.session);
  }
  runtime.release();
}

const HOST_CLOSED = new WeakSet<object>();

export function markNativeSessionHostClosed(owner: object): void {
  HOST_CLOSED.add(owner);
  releaseNativeSessionLease(owner);
  if (LEASE_RUNTIMES.has(owner)) scheduleSessionLeaseRecheck(owner);
}
