import {
  MAX_PIXEL_SURFACE_DIMENSION,
  type PixelSurfaceCapabilityWitness,
  type PixelSurfaceNativeRequest,
} from "@sytui/core";

import type { NativeSessionValue } from "./native-session-types.ts";

const FREEZE = Object.freeze;
const ADAPTERS = new WeakMap<object, NativePixelSurfaceSessionAdapter>();
const RECOVERIES = new WeakMap<object, () => void>();

export type NativePixelSurfaceCapability = PixelSurfaceCapabilityWitness;

/** Native acknowledgement that a prepared replacement became the owner. */
export interface NativePixelSurfaceSwapAcknowledgement {
  readonly prepared: true;
  readonly committed: true;
}

/** Adapter captured only while constructing a verified native session. */
export interface NativePixelSurfaceSessionAdapter {
  readonly sessionIdentity: object;
  readonly currentCapability: () => NativePixelSurfaceCapability;
  readonly maxResidentBytes: number;
  readonly isDisposed: () => boolean;
  readonly admit: (request: PixelSurfaceNativeRequest) => unknown;
  readonly replace: (receipt: object, request: PixelSurfaceNativeRequest) => unknown;
  readonly commitReplace: (
    receipt: object,
    replacement: object,
  ) => NativePixelSurfaceSwapAcknowledgement;
  readonly cleanup: (receipt: object) => unknown;
  readonly abort: (receipt: object) => void;
}

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

/**
 * Build a pixel adapter from methods on the already checked N-API session.
 * Pixel resources are intentionally unavailable when either the live Kitty
 * witness or the matching custom-Paint session is missing.
 */
export function createNativePixelSurfaceAdapter(
  value: NativeSessionValue,
  artifactPath: string,
  sessionIdentity: object | undefined,
  isDisposed: () => boolean,
  invalidNativeArtifact: NativeArtifactFailure,
  disposedError: () => Error,
): NativePixelSurfaceSessionAdapter | undefined {
  const capability = firstMethod(value, ["pixel_surface_capability", "pixelSurfaceCapability"]);
  const admit = firstMethod(value, ["admit_pixel_surface", "admitPixelSurface"]);
  const replace = firstMethod(value, [
    "prepare_replace_pixel_surface",
    "prepareReplacePixelSurface",
    "prepare_pixel_surface_replacement",
    "preparePixelSurfaceReplacement",
  ]);
  const commitReplace = firstMethod(value, [
    "commit_pixel_surface_swap",
    "commitPixelSurfaceSwap",
    "commit_pixel_surface_replacement",
    "commitPixelSurfaceReplacement",
    "commit_replace_pixel_surface",
    "commitReplacePixelSurface",
  ]);
  const cleanup = firstMethod(value, ["cleanup_pixel_surface", "cleanupPixelSurface"]);
  const abort = firstMethod(value, ["abort_pixel_surface", "abortPixelSurface"]);
  if (
    !isFunction(capability) ||
    !isFunction(admit) ||
    !isFunction(replace) ||
    !isFunction(commitReplace) ||
    !isFunction(cleanup) ||
    !isFunction(abort) ||
    sessionIdentity === undefined
  ) {
    return undefined;
  }
  if (!isObjectLike(sessionIdentity) || !Object.isFrozen(sessionIdentity)) {
    throw invalidNativeArtifact(
      "the native pixel adapter had no frozen custom-Paint identity",
      artifactPath,
    );
  }
  const currentCapability = (): NativePixelSurfaceCapability =>
    exactCapability(Reflect.apply(capability, value, []), artifactPath, invalidNativeArtifact);
  const maxResidentBytes = nativeLimit(value, artifactPath, invalidNativeArtifact);
  // Capability is read when the host asks to mint authority. Keeping the
  // adapter on an unsupported session leaves the rest of the native session
  // usable while still preventing any pixel authority from being issued.
  return FREEZE({
    abort: (receipt: object): void => {
      if (isDisposed()) throw disposedError();
      const result = Reflect.apply(abort, value, [receipt]);
      if (result !== undefined && result !== true) {
        throw new TypeError("native pixel surface rollback acknowledgement was malformed");
      }
    },
    admit: (request: PixelSurfaceNativeRequest): unknown => {
      if (isDisposed()) throw disposedError();
      return Reflect.apply(admit, value, [request]);
    },
    cleanup: (receipt: object): unknown => {
      if (isDisposed()) throw disposedError();
      return Reflect.apply(cleanup, value, [receipt]);
    },
    currentCapability,
    isDisposed,
    maxResidentBytes,
    replace: (receipt: object, request: PixelSurfaceNativeRequest): unknown => {
      if (isDisposed()) throw disposedError();
      return Reflect.apply(replace, value, [receipt, request]);
    },
    commitReplace: (
      receipt: object,
      replacement: object,
    ): NativePixelSurfaceSwapAcknowledgement => {
      if (isDisposed()) throw disposedError();
      return exactSwapAcknowledgement(
        Reflect.apply(commitReplace, value, [receipt, replacement]),
        artifactPath,
        invalidNativeArtifact,
      );
    },
    sessionIdentity,
  });
}

/** Bind the immutable adapter to one exact loaded native session handle. */
export function bindNativePixelSurfaceAdapter(
  session: object,
  adapter: NativePixelSurfaceSessionAdapter,
): void {
  const existing = ADAPTERS.get(session);
  if (existing !== undefined && existing !== adapter) {
    throw new TypeError("native pixel adapter was already bound to this session");
  }
  ADAPTERS.set(session, adapter);
}

/** Read the adapter by exact loaded native session identity. */
export function nativePixelSurfaceAdapter(
  session: unknown,
): NativePixelSurfaceSessionAdapter | undefined {
  return isObjectLike(session) ? ADAPTERS.get(session) : undefined;
}

/** Install cleanup recovery before the native session is closed. */
export function bindNativePixelSurfaceRecovery(session: object, recover: () => void): void {
  RECOVERIES.set(session, recover);
}

/** Retry unresolved pixel rollback/cleanup before native session disposal. */
export function recoverNativePixelSurfaceSession(session: object | undefined): void {
  if (session !== undefined) RECOVERIES.get(session)?.();
}

function exactCapability(
  value: unknown,
  artifactPath: string,
  invalidNativeArtifact: NativeArtifactFailure,
): NativePixelSurfaceCapability {
  if (!isPlainRecord(value)) {
    throw invalidNativeArtifact("the native pixel capability witness was malformed", artifactPath);
  }
  const profile = ownValue(value, "profile");
  const state = ownValue(value, "state");
  const sessionGeneration = ownValue(value, "sessionGeneration");
  const routeGeneration = ownValue(value, "routeGeneration");
  const resizeGeneration = ownValue(value, "resizeGeneration");
  const columns = geometryDimension(value, "columns");
  const rows = geometryDimension(value, "rows");
  const cellWidth = geometryDimension(value, "cellWidth");
  const cellHeight = geometryDimension(value, "cellHeight");
  const windowWidth = geometryDimension(value, "windowWidth");
  const windowHeight = geometryDimension(value, "windowHeight");
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== 11 ||
    !keys.every(
      (key) =>
        typeof key === "string" &&
        [
          "profile",
          "state",
          "sessionGeneration",
          "routeGeneration",
          "resizeGeneration",
          "columns",
          "rows",
          "cellWidth",
          "cellHeight",
          "windowWidth",
          "windowHeight",
        ].includes(key),
    ) ||
    profile !== "kitty" ||
    state !== "supported" ||
    typeof sessionGeneration !== "string" ||
    !/^[1-9][0-9]{0,19}$/u.test(sessionGeneration) ||
    typeof routeGeneration !== "string" ||
    routeGeneration.length === 0 ||
    new TextEncoder().encode(routeGeneration).byteLength > 64 ||
    hasControlCharacter(routeGeneration) ||
    typeof resizeGeneration !== "string" ||
    !/^(?:0|[1-9][0-9]{0,19})$/u.test(resizeGeneration) ||
    columns * cellWidth !== windowWidth ||
    rows * cellHeight !== windowHeight
  ) {
    throw invalidNativeArtifact(
      "the native pixel capability was not exact Kitty support",
      artifactPath,
    );
  }
  return FREEZE({
    cellHeight,
    cellWidth,
    columns,
    profile,
    resizeGeneration,
    routeGeneration,
    rows,
    sessionGeneration,
    state,
    windowHeight,
    windowWidth,
  });
}

function geometryDimension(value: Readonly<Record<string, unknown>>, key: string): number {
  const dimension = ownValue(value, key);
  if (
    typeof dimension !== "number" ||
    !Number.isSafeInteger(dimension) ||
    dimension < 1 ||
    dimension > MAX_PIXEL_SURFACE_DIMENSION
  ) {
    throw new TypeError(`native pixel capability field ${key} was invalid`);
  }
  return dimension;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function nativeLimit(
  value: NativeSessionValue,
  artifactPath: string,
  invalidNativeArtifact: NativeArtifactFailure,
): number {
  const candidate = firstMethod(value, [
    "pixel_surface_max_resident_bytes",
    "pixelSurfaceMaxResidentBytes",
  ]);
  const result = isFunction(candidate)
    ? Reflect.apply(candidate, value, [])
    : candidate === undefined
      ? undefined
      : candidate;
  if (
    result !== undefined &&
    (typeof result !== "number" || !Number.isSafeInteger(result) || result < 1)
  ) {
    throw invalidNativeArtifact("the native pixel resident-byte limit was malformed", artifactPath);
  }
  return result ?? 64 * 1024 * 1024;
}

function firstMethod(value: NativeSessionValue, keys: readonly string[]): unknown {
  for (const key of keys) {
    const candidate = ownValueOrUndefined(value, key);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

function ownValueOrUndefined(value: object, key: string): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      return "value" in descriptor ? descriptor.value : undefined;
    }
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}

function ownValue(value: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new TypeError(`native pixel capability field ${key} was missing or accessor-backed`);
  }
  return descriptor.value;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

function exactSwapAcknowledgement(
  value: unknown,
  artifactPath: string,
  invalidNativeArtifact: NativeArtifactFailure,
): NativePixelSurfaceSwapAcknowledgement {
  if (!isPlainRecord(value)) {
    throw invalidNativeArtifact(
      "the native pixel surface replacement acknowledgement was malformed",
      artifactPath,
    );
  }
  const keys = Reflect.ownKeys(value);
  const prepared = ownValue(value, "prepared");
  const committed = ownValue(value, "committed");
  if (
    keys.length !== 2 ||
    !keys.every((key) => key === "prepared" || key === "committed") ||
    prepared !== true ||
    committed !== true
  ) {
    throw invalidNativeArtifact(
      "the native pixel surface replacement acknowledgement was not a prepared committed swap",
      artifactPath,
    );
  }
  return FREEZE({ committed: true, prepared: true });
}

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}
