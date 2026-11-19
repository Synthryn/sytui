/** Returns false instead of invoking a hostile proxy's prototype trap. */
export function isNativeUint8Array(value: unknown): value is Uint8Array {
  try {
    return value instanceof Uint8Array;
  } catch {
    // A hostile proxy trap that throws is not a Uint8Array.
    return false;
  }
}

/** Returns false instead of invoking a hostile proxy's prototype trap. */
export function isNativeError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    // A hostile proxy trap that throws is not an Error.
    return false;
  }
}

export function nativeFailure(value: unknown, fallback = "native facade operation failed"): Error {
  return isNativeError(value) ? value : new Error(fallback, { cause: value });
}

export function nativeFailureMessage(value: unknown, fallback: string): string {
  if (!isNativeError(value)) return fallback;
  try {
    return typeof value.message === "string" && value.message.length > 0 ? value.message : fallback;
  } catch {
    // A throwing message getter yields the fallback text.
    return fallback;
  }
}
