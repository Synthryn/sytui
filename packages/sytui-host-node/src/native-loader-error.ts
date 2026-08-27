import type { NativeLoaderError } from "./native.ts";

const OWNED_NATIVE_LOADER_ERRORS = new WeakSet<object>();

export function markNativeLoaderError(error: NativeLoaderError): void {
  OWNED_NATIVE_LOADER_ERRORS.add(error);
}

/** Identify errors constructed by this host module, not prototype lookalikes. */
export function isOwnedNativeLoaderError(value: unknown): value is NativeLoaderError {
  return typeof value === "object" && value !== null && OWNED_NATIVE_LOADER_ERRORS.has(value);
}
