import type { NativeSessionHandle } from "@sytui/host-node";
import { SytuiAppError } from "./errors.ts";

const ACTIVE_SESSION_LEASES = new WeakMap<object, object>();
const LEASE_RUNTIMES = new WeakMap<
  object,
  Readonly<{ readonly release: () => void; readonly waitForHostClose: boolean }>
>();

/** Atomically reserve one native session for one live facade. */
export function acquireNativeSessionLease(session: NativeSessionHandle): () => void {
  if (ACTIVE_SESSION_LEASES.has(session)) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: "native session is already attached to another application",
      remedy: "close the existing application before reusing its native session",
    });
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
): void {
  LEASE_RUNTIMES.set(owner, Object.freeze({ release, waitForHostClose }));
}

export function hasNativeSessionLease(owner: object): boolean {
  return LEASE_RUNTIMES.has(owner);
}

export function releaseNativeSessionLease(owner: object): void {
  const runtime = LEASE_RUNTIMES.get(owner);
  if (runtime === undefined) return;
  if (runtime.waitForHostClose && !HOST_CLOSED.has(owner)) return;
  LEASE_RUNTIMES.delete(owner);
  runtime.release();
}

const HOST_CLOSED = new WeakSet<object>();

export function markNativeSessionHostClosed(owner: object): void {
  HOST_CLOSED.add(owner);
  releaseNativeSessionLease(owner);
}
