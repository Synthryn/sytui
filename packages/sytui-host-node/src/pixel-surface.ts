import {
  MAX_PIXEL_SURFACE_BYTES,
  type PixelSurface,
  type PixelSurfaceNativeRequest,
} from "@sytui/core";
import {
  bindPixelSurfaceNativeSession,
  issuePixelSurfaceCleanupReceipt,
  issuePixelSurfaceNativeReceipt,
  registerPixelSurfaceNativeSession,
  type PixelSurfaceNativeSessionAdapter,
  type PixelSurfaceNativeSessionBinding,
} from "@sytui/core/_private/pixel-surface";

const FREEZE = Object.freeze;
const HOST_SESSIONS = new WeakMap<object, PixelSurfaceNativeSessionBinding>();
const CLEANUPS = new WeakMap<object, { attempts: number; token?: object; terminal?: Error }>();
const ABORTED = new WeakSet<object>();
const MAX_CLEANUP_ATTEMPTS = 3;

/** Exact native result paired with a receipt issued by the loaded engine. */
export interface NativePixelSurfaceAdmission {
  readonly receipt: object;
  readonly output: unknown;
}

/** Native resource driver owned by one loaded session, never one surface. */
export interface NativePixelSurfaceDriver {
  readonly sessionIdentity: object;
  readonly capability: NativePixelSurfaceCapability;
  readonly maxResidentBytes?: number;
  readonly admit: (request: PixelSurfaceNativeRequest) => unknown;
  readonly replace: (receipt: object, request: PixelSurfaceNativeRequest) => unknown;
  readonly cleanup: (receipt: object) => unknown;
  readonly abort: (receipt: object) => void;
}

/** Exact host-issued Kitty profile and state required for raster admission. */
export interface NativePixelSurfaceCapability {
  readonly profile: "kitty";
  readonly state: "supported";
  readonly sessionGeneration: string;
}

/** Opaque host session identity used to bind pixel surfaces. */
export type NativePixelSurfaceSession = object;

/** Register one exact Kitty-capable native driver for a session. */
export function createNativePixelSurfaceSession(
  driver: NativePixelSurfaceDriver,
): NativePixelSurfaceSession {
  const session = FREEZE({});
  let binding: PixelSurfaceNativeSessionBinding | undefined;
  const adapter: PixelSurfaceNativeSessionAdapter = {
    abort: (_surface, receipt): void => {
      if (ABORTED.has(receipt)) return;
      ABORTED.add(receipt);
      driver.abort(receipt);
    },
    admit: (surface, request): unknown => {
      const result = callNativeAdmission(driver, () => driver.admit(request));
      if (ABORTED.has(result.receipt)) {
        throw new TypeError("native pixel surface receipt was replayed after rollback");
      }
      return issuePixelSurfaceNativeReceipt(
        surface,
        requireBinding(binding),
        result.output,
        request.rgba.byteLength,
        result.receipt,
      );
    },
    capability: driver.capability,
    cleanup: (surface, receipt): unknown => {
      const state = CLEANUPS.get(receipt) ?? { attempts: 0 };
      if (state.token !== undefined) return state.token;
      if (state.terminal !== undefined) throw state.terminal;
      if (state.attempts >= MAX_CLEANUP_ATTEMPTS) {
        state.terminal = new Error("native pixel surface cleanup retry limit reached");
        CLEANUPS.set(receipt, state);
        throw state.terminal;
      }
      state.attempts += 1;
      let nativeCleanupCompleted = false;
      try {
        const nativeReceipt = nativeObject(driver.cleanup(receipt));
        nativeCleanupCompleted = true;
        const token = issuePixelSurfaceCleanupReceipt(
          surface,
          requireBinding(binding),
          receipt,
          nativeReceipt,
        );
        state.token = token;
        CLEANUPS.set(receipt, state);
        return token;
      } catch (cause: unknown) {
        const error = new Error("native pixel surface cleanup failed", { cause });
        if (nativeCleanupCompleted || state.attempts >= MAX_CLEANUP_ATTEMPTS) {
          state.terminal = error;
        }
        CLEANUPS.set(receipt, state);
        throw error;
      }
    },
    maxResidentBytes: driver.maxResidentBytes ?? MAX_PIXEL_SURFACE_BYTES,
    replace: (surface, receipt, request): unknown => {
      const result = callNativeAdmission(driver, () => driver.replace(receipt, request));
      if (ABORTED.has(result.receipt)) {
        throw new TypeError("native pixel surface receipt was replayed after rollback");
      }
      return issuePixelSurfaceNativeReceipt(
        surface,
        requireBinding(binding),
        result.output,
        request.rgba.byteLength,
        result.receipt,
      );
    },
    sessionIdentity: driver.sessionIdentity,
  };
  binding = registerPixelSurfaceNativeSession(adapter);
  HOST_SESSIONS.set(session, binding);
  return session;
}

/** Bind a core pixel surface to one host-issued native session authority. */
export function bindNativePixelSurface(
  surface: PixelSurface,
  session: NativePixelSurfaceSession,
): void {
  if (!isObjectLike(session)) throw new TypeError("pixel surface native session was malformed");
  const binding = HOST_SESSIONS.get(session);
  if (binding === undefined) throw new TypeError("pixel surface native session was not issued");
  bindPixelSurfaceNativeSession(surface, binding);
}

/** Return the current aggregate native allocation for one opaque session. */
export function nativePixelSurfaceResidentBytes(session: NativePixelSurfaceSession): number {
  if (!isObjectLike(session)) throw new TypeError("pixel surface native session was malformed");
  const binding = HOST_SESSIONS.get(session);
  if (binding === undefined) throw new TypeError("pixel surface native session was not issued");
  return binding.residentBytes();
}

/** Admit one bound surface through its session-owned driver. */
export function admitNativePixelSurface(
  surface: PixelSurface,
  options: { readonly forceCell?: boolean } = {},
): ReturnType<PixelSurface["admit"]> {
  return surface.admit(options);
}

/** Keep native output receipts structurally closed before core admission. */
function nativeAdmission(value: unknown): NativePixelSurfaceAdmission {
  if (!isRecord(value)) throw new TypeError("native pixel surface admission was malformed");
  const receipt = ownValue(value, "receipt");
  const output = ownValue(value, "output");
  if (!isObjectLike(receipt) || output === undefined) {
    throw new TypeError("native pixel surface admission receipt was malformed");
  }
  return FREEZE({ output, receipt });
}

function callNativeAdmission(
  driver: NativePixelSurfaceDriver,
  call: () => unknown,
): NativePixelSurfaceAdmission {
  let value: unknown;
  try {
    value = call();
    return nativeAdmission(value);
  } catch (cause: unknown) {
    const receipt = receiptFrom(value);
    if (receipt === undefined || ABORTED.has(receipt)) {
      throw new Error("native pixel surface admission failed", { cause });
    }
    ABORTED.add(receipt);
    try {
      driver.abort(receipt);
    } catch (abortCause: unknown) {
      throw new Error("native pixel surface admission rollback failed", { cause: abortCause });
    }
    throw new Error("native pixel surface admission failed", { cause });
  }
}

function receiptFrom(value: unknown): object | undefined {
  if (!isRecord(value)) return undefined;
  const receipt = Object.getOwnPropertyDescriptor(value, "receipt");
  if (receipt === undefined || !("value" in receipt)) return undefined;
  return isObjectLike(receipt.value) ? receipt.value : undefined;
}

function nativeObject(value: unknown): object {
  if (!isObjectLike(value))
    throw new TypeError("native pixel surface cleanup receipt was malformed");
  return value;
}

function requireBinding(
  binding: PixelSurfaceNativeSessionBinding | undefined,
): PixelSurfaceNativeSessionBinding {
  if (binding === undefined)
    throw new TypeError("pixel surface native session was not initialized");
  return binding;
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

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}
