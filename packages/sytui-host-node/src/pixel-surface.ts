import type { PixelSurface } from "@sytui/core";
import {
  bindPixelSurfaceNativeSession,
  commitPixelSurfaceCleanup,
  issuePixelSurfaceCleanupReceipt,
  issuePixelSurfaceNativeReceipt,
  isPixelSurfaceNativeReceiptFresh,
  pixelSurfaceNativeBinding,
  registerPixelSurfaceNativeSession,
  releasePixelSurfaceNativeReservation,
  type PixelSurfaceNativeReservation,
  type PixelSurfaceNativeSessionAdapter,
  type PixelSurfaceNativeSessionBinding,
} from "@sytui/core/_private/pixel-surface";

import {
  bindNativePixelSurfaceRecovery,
  nativePixelSurfaceAdapter,
  type NativePixelSurfaceCapability,
  type NativePixelSurfaceSessionAdapter,
} from "./native-pixel-surface-private.ts";
import { isLoadedNativeSession, NativeLoaderError, type NativeSessionHandle } from "./native.ts";
import { nativeCustomPaintSession } from "./native-custom-paint-private.ts";

const FREEZE = Object.freeze;
const HOST_SESSIONS = new WeakMap<object, HostPixelSurfaceSession>();
const NATIVE_SESSIONS = new WeakMap<object, object>();
const ABORTS = new WeakMap<object, AbortState>();
const CLEANUPS = new WeakMap<object, CleanupState>();

interface NativePixelSurfaceAdmission {
  readonly receipt: object;
  readonly output: unknown;
}

/** Opaque host token; binding and receipt authority never becomes public data. */
export type NativePixelSurfaceSession = object;

interface HostPixelSurfaceSession {
  readonly adapter: PixelSurfaceNativeSessionAdapter;
  readonly binding: PixelSurfaceNativeSessionBinding;
  readonly native: NativePixelSurfaceSessionAdapter;
  readonly nativeSession: Pick<NativeSessionHandle, "isDisposed">;
  readonly pending: Set<PendingRecovery>;
  readonly cleanups: Set<CleanupState>;
  readonly token: object;
}

interface PendingRecovery {
  readonly native: NativePixelSurfaceSessionAdapter;
  readonly receipt: object;
  readonly reservation: PixelSurfaceNativeReservation;
  readonly surface: object;
}

interface AbortState {
  status: "in-progress" | "failed" | "completed";
  error?: Error;
}

interface CleanupState {
  readonly binding: PixelSurfaceNativeSessionBinding;
  readonly native: NativePixelSurfaceSessionAdapter;
  readonly nativeSession: HostPixelSurfaceSession;
  readonly receipt: object;
  readonly surface: object;
  status: "in-progress" | "failed" | "completed";
  nativeReceipt?: object;
  token?: object;
  error?: Error;
}

/**
 * Create a host token from a loaded native session. The core authority is
 * minted only after the session's live pixel and custom-Paint adapters have
 * proved the same session identity.
 */
export function createNativePixelSurfaceSession(
  session: Pick<NativeSessionHandle, "isDisposed">,
): NativePixelSurfaceSession {
  assertLoadedSession(session);
  const existing = NATIVE_SESSIONS.get(session);
  if (existing !== undefined) return existing;
  const native = nativePixelSurfaceAdapter(session);
  const customPaint = nativeCustomPaintSession(session);
  if (native === undefined || customPaint === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native session does not expose Kitty pixel and custom-Paint support",
    );
  }
  if (native.sessionIdentity !== customPaint.sessionIdentity) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native pixel and custom-Paint adapters did not share one session identity",
    );
  }
  if (session.isDisposed()) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native session is already disposed",
    );
  }
  const capability = native.currentCapability();
  let host: HostPixelSurfaceSession | undefined;
  let binding: PixelSurfaceNativeSessionBinding | undefined;
  const adapter: PixelSurfaceNativeSessionAdapter = {
    abort: (surface, receipt, reservation): void => {
      const current = requireHost(host);
      abortNative(current, receipt, reservation, surface);
    },
    admit: (surface, request, reservation): unknown => {
      const current = requireHost(host);
      const result = invokeNativeAdmission(current, surface, reservation, () =>
        native.admit(request),
      );
      try {
        return issuePixelSurfaceNativeReceipt(
          surface,
          requireBinding(binding),
          result.output,
          request.rgba.byteLength,
          result.receipt,
          reservation,
        );
      } catch (cause: unknown) {
        rollbackNative(current, surface, result.receipt, reservation);
        throw cause;
      }
    },
    capability,
    cleanup: (surface, receipt): unknown => {
      const current = requireHost(host);
      return cleanupNative(current, surface, receipt);
    },
    finalizeCleanup: (surface, receipt, cleanup): void => {
      finalizeCleanup(requireHost(host), surface, receipt, cleanup);
    },
    commitReplace: (receipt, replacement): void => {
      requireHost(host).native.commitReplace(receipt, replacement);
    },
    currentCapability: (): NativePixelSurfaceCapability => native.currentCapability(),
    isDisposed: (): boolean => native.isDisposed() || session.isDisposed(),
    maxResidentBytes: native.maxResidentBytes,
    recover: (surface): void => {
      recoverPending(requireHost(host), surface);
    },
    replace: (surface, receipt, request, reservation): unknown => {
      const current = requireHost(host);
      const result = invokeNativeAdmission(current, surface, reservation, () =>
        native.replace(receipt, request),
      );
      try {
        return issuePixelSurfaceNativeReceipt(
          surface,
          requireBinding(binding),
          result.output,
          request.rgba.byteLength,
          result.receipt,
          reservation,
        );
      } catch (cause: unknown) {
        rollbackNative(current, surface, result.receipt, reservation);
        throw cause;
      }
    },
    sessionIdentity: native.sessionIdentity,
  };
  binding = registerPixelSurfaceNativeSession(adapter);
  const token = FREEZE({});
  host = {
    adapter,
    binding,
    cleanups: new Set(),
    native,
    nativeSession: session,
    pending: new Set(),
    token,
  };
  HOST_SESSIONS.set(token, host);
  NATIVE_SESSIONS.set(session, token);
  bindNativePixelSurfaceRecovery(session, () => recoverPending(host, undefined, true));
  return token;
}

/** Bind a core-created surface to one host-issued token. */
export function bindNativePixelSurface(
  surface: PixelSurface,
  session: NativePixelSurfaceSession,
): void {
  const host = hostSession(session);
  assertHostLive(host);
  bindPixelSurfaceNativeSession(surface, host.binding);
}

/** Return committed native bytes; pending reservations are intentionally omitted. */
export function nativePixelSurfaceResidentBytes(session: NativePixelSurfaceSession): number {
  const host = hostSession(session);
  assertHostLive(host);
  return host.binding.residentBytes();
}

/** Admit one bound surface through the loaded native session. */
export function admitNativePixelSurface(
  session: Pick<NativeSessionHandle, "isDisposed">,
  surface: PixelSurface,
  options: { readonly forceCell?: boolean } = {},
): ReturnType<PixelSurface["admit"]> {
  assertLoadedSession(session);
  if (session.isDisposed()) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native session is already disposed",
    );
  }
  let host: HostPixelSurfaceSession;
  try {
    host = hostSession(createNativePixelSurfaceSession(session));
  } catch (cause: unknown) {
    if (isUnavailablePixelAuthority(cause)) return surface.admit(options);
    throw cause;
  }
  assertHostLive(host);
  const existing = pixelSurfaceNativeBinding(surface);
  if (existing === undefined) {
    bindPixelSurfaceNativeSession(surface, host.binding);
  } else if (existing !== host.binding) {
    throw new TypeError("pixel surface native session authority was already bound");
  }
  return surface.admit(options);
}

function isUnavailablePixelAuthority(cause: unknown): boolean {
  return (
    (cause instanceof NativeLoaderError && cause.code === "SYTUI_NATIVE_API_UNSUPPORTED") ||
    (cause instanceof Error && cause.message.includes("SYTUI_NAPI_UNSUPPORTED:"))
  );
}

function invokeNativeAdmission(
  host: HostPixelSurfaceSession,
  surface: object,
  reservation: PixelSurfaceNativeReservation,
  call: () => unknown,
): NativePixelSurfaceAdmission {
  let value: unknown;
  try {
    value = call();
    return nativeAdmission(value);
  } catch (cause: unknown) {
    const receipt = receiptFrom(value);
    if (receipt === undefined) {
      // A native call that produced no receipt did not transfer ownership.
      releasePixelSurfaceNativeReservation(reservation);
      throw new Error("native pixel surface admission failed", { cause });
    }
    rollbackNative(host, surface, receipt, reservation);
    throw new Error("native pixel surface admission failed", { cause });
  }
}

function rollbackNative(
  host: HostPixelSurfaceSession,
  surface: object,
  receipt: object,
  reservation: PixelSurfaceNativeReservation,
): void {
  if (!isPixelSurfaceNativeReceiptFresh(receipt)) {
    releasePixelSurfaceNativeReservation(reservation);
    return;
  }
  try {
    abortNative(host, receipt, reservation, surface);
    releasePixelSurfaceNativeReservation(reservation);
  } catch (abortCause: unknown) {
    rememberRecovery(host, { native: host.native, receipt, reservation, surface });
    throw new Error("native pixel surface rollback failed", {
      cause: abortCause,
    });
  }
}

function abortNative(
  host: HostPixelSurfaceSession,
  receipt: unknown,
  reservation: PixelSurfaceNativeReservation | undefined,
  surface: object,
): void {
  if (!isObjectLike(receipt)) throw new TypeError("native pixel surface receipt was malformed");
  const state = ABORTS.get(receipt);
  if (state?.status === "completed") {
    if (reservation !== undefined) releasePixelSurfaceNativeReservation(reservation);
    return;
  }
  if (state?.status === "in-progress") {
    throw new Error("native pixel surface rollback is already in progress");
  }
  const next: AbortState = { status: "in-progress" };
  ABORTS.set(receipt, next);
  try {
    host.native.abort(receipt);
    next.status = "completed";
    next.error = undefined;
    if (reservation !== undefined) releasePixelSurfaceNativeReservation(reservation);
    removeRecovery(host, receipt);
  } catch (cause: unknown) {
    next.status = "failed";
    next.error = toError(cause, "native pixel surface rollback failed");
    if (reservation !== undefined) {
      rememberRecovery(host, { native: host.native, receipt, reservation, surface });
    }
    throw next.error;
  }
}

function recoverPending(
  host: HostPixelSurfaceSession,
  surface?: object,
  includeCleanups = false,
): void {
  for (const pending of host.pending) {
    if (surface !== undefined && pending.surface !== surface) continue;
    try {
      abortNative(host, pending.receipt, pending.reservation, pending.surface);
      releasePixelSurfaceNativeReservation(pending.reservation);
      host.pending.delete(pending);
    } catch {
      throw new Error("native pixel surface rollback remains pending");
    }
  }
  if (includeCleanups) recoverCleanups(host, surface);
}

function recoverCleanups(host: HostPixelSurfaceSession, surface?: object): void {
  for (const cleanup of host.cleanups) {
    if (surface !== undefined && cleanup.surface !== surface) continue;
    try {
      const token = cleanupNative(host, cleanup.surface, cleanup.receipt);
      commitPixelSurfaceCleanup(token, cleanup.surface, cleanup.binding);
      finalizeCleanup(host, cleanup.surface, cleanup.receipt, token);
    } catch {
      throw new Error("native pixel surface cleanup remains pending");
    }
  }
}

function cleanupNative(host: HostPixelSurfaceSession, surface: object, receipt: object): object {
  const binding = host.binding;
  let state = CLEANUPS.get(receipt);
  if (state !== undefined) {
    if (state.nativeSession !== host)
      throw new TypeError("native cleanup belonged to another session");
    if (state.status === "completed") {
      if (state.token === undefined) throw new TypeError("native cleanup token was missing");
      return state.token;
    }
    if (state.status === "in-progress") {
      throw new Error("native pixel surface cleanup is already in progress");
    }
  } else {
    state = {
      binding,
      native: host.native,
      nativeSession: host,
      receipt,
      surface,
      status: "in-progress",
    };
    CLEANUPS.set(receipt, state);
    host.cleanups.add(state);
  }
  state.status = "in-progress";
  try {
    const nativeReceipt =
      state.nativeReceipt ?? nativeObject(host.native.cleanup(receipt), "native cleanup receipt");
    state.nativeReceipt = nativeReceipt;
    const token = issuePixelSurfaceCleanupReceipt(surface, binding, receipt, nativeReceipt);
    state.token = token;
    state.status = "completed";
    state.error = undefined;
    return token;
  } catch (cause: unknown) {
    state.status = "failed";
    state.error = toError(cause, "native pixel surface cleanup failed");
    throw state.error;
  }
}

function finalizeCleanup(
  host: HostPixelSurfaceSession,
  surface: object,
  receipt: object,
  token: object,
): void {
  const state = CLEANUPS.get(receipt);
  if (
    state === undefined ||
    state.nativeSession !== host ||
    state.surface !== surface ||
    state.status !== "completed" ||
    state.token !== token
  ) {
    throw new TypeError("native pixel surface cleanup finalization was stale");
  }
  host.cleanups.delete(state);
}

function rememberRecovery(host: HostPixelSurfaceSession, pending: PendingRecovery): void {
  for (const existing of host.pending) {
    if (existing.receipt === pending.receipt) return;
  }
  host.pending.add(pending);
}

function removeRecovery(host: HostPixelSurfaceSession, receipt: object): void {
  for (const pending of host.pending) {
    if (pending.receipt === receipt) host.pending.delete(pending);
  }
}

function assertLoadedSession(session: Pick<NativeSessionHandle, "isDisposed">): void {
  if (!isLoadedNativeSession(session)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "pixel surface helpers require a session created by the loaded native binding",
    );
  }
}

function assertHostLive(host: HostPixelSurfaceSession): void {
  if (host.nativeSession.isDisposed() || host.native.isDisposed()) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native session is already disposed",
    );
  }
  const current = host.native.currentCapability();
  if (!sameCapability(current, host.binding.capability)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native pixel capability generation is stale",
    );
  }
  const customPaint = nativeCustomPaintSession(host.nativeSession);
  if (customPaint === undefined || customPaint.sessionIdentity !== host.binding.sessionIdentity) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native custom-Paint authority is stale",
    );
  }
}

function hostSession(session: NativePixelSurfaceSession): HostPixelSurfaceSession {
  if (!isObjectLike(session)) throw new TypeError("pixel surface native session was malformed");
  const host = HOST_SESSIONS.get(session);
  if (host === undefined) throw new TypeError("pixel surface native session was not issued");
  return host;
}

function requireHost(host: HostPixelSurfaceSession | undefined): HostPixelSurfaceSession {
  if (host === undefined) throw new TypeError("pixel surface native session was not initialized");
  return host;
}

function requireBinding(
  binding: PixelSurfaceNativeSessionBinding | undefined,
): PixelSurfaceNativeSessionBinding {
  if (binding === undefined)
    throw new TypeError("pixel surface native session was not initialized");
  return binding;
}

function nativeAdmission(value: unknown): NativePixelSurfaceAdmission {
  if (!isRecord(value)) throw new TypeError("native pixel surface admission was malformed");
  if (!hasExactKeys(value, ["receipt", "output"])) {
    throw new TypeError("native pixel surface admission had unexpected fields");
  }
  const receipt = ownValue(value, "receipt");
  const output = ownValue(value, "output");
  if (!isObjectLike(receipt) || output === undefined) {
    throw new TypeError("native pixel surface admission receipt was malformed");
  }
  return FREEZE({ output, receipt });
}

function receiptFrom(value: unknown): object | undefined {
  if (!isRecord(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, "receipt");
  if (descriptor === undefined || !("value" in descriptor)) return undefined;
  return isObjectLike(descriptor.value) ? descriptor.value : undefined;
}

function nativeObject(value: unknown, label: string): object {
  if (!isObjectLike(value)) throw new TypeError(`${label} was malformed`);
  return value;
}

function toError(value: unknown, message: string): Error {
  return value instanceof Error ? value : new Error(message, { cause: value });
}

function sameCapability(
  left: NativePixelSurfaceCapability,
  right: NativePixelSurfaceCapability,
): boolean {
  return (
    left.profile === right.profile &&
    left.state === right.state &&
    left.sessionGeneration === right.sessionGeneration &&
    left.routeGeneration === right.routeGeneration &&
    left.resizeGeneration === right.resizeGeneration &&
    left.columns === right.columns &&
    left.rows === right.rows &&
    left.cellWidth === right.cellWidth &&
    left.cellHeight === right.cellHeight &&
    left.windowWidth === right.windowWidth &&
    left.windowHeight === right.windowHeight
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    const prototype = Reflect.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function ownValue(value: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new TypeError(`native pixel surface ${key} was missing or accessor-backed`);
  }
  return descriptor.value;
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === "string" && expected.includes(key))
  );
}

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}
