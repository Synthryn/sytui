/** A non-null, non-array object, read as an untrusted string-keyed record. */
export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-negative safe integer, the shape of every count and length the native boundary reports. */
export function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isPositiveCount(value: unknown): value is number {
  return isSafeCount(value) && value > 0;
}

export function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

export function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function isUint32(value: unknown): value is number {
  return isSafeCount(value) && value <= 0xffff_ffff;
}

export function isInt32(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= -0x8000_0000 &&
    value <= 0x7fff_ffff
  );
}

const UINT64_MAX = 18_446_744_073_709_551_615n;

/** A decimal string without leading zeros that fits an unsigned 64-bit integer. */
export function isCanonicalUint64(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/u.test(value)) return false;
  return BigInt(value) <= UINT64_MAX;
}

/** Reads the three members through a try block so a hostile proxy answers `false` instead of throwing. */
export function isAbortSignal(value: unknown): value is AbortSignal {
  if (typeof value !== "object" || value === null) return false;
  try {
    const candidate = value as {
      readonly aborted?: unknown;
      readonly addEventListener?: unknown;
      readonly removeEventListener?: unknown;
    };
    return (
      typeof candidate.aborted === "boolean" &&
      typeof candidate.addEventListener === "function" &&
      typeof candidate.removeEventListener === "function"
    );
  } catch {
    return false;
  }
}

/** Reads `then` through a try block so a hostile proxy answers `false` instead of throwing. */
export function isPromiseLike<Value = unknown>(value: unknown): value is PromiseLike<Value> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    return typeof Reflect.get(value, "then") === "function";
  } catch {
    return false;
  }
}

/**
 * Bytes safe to lend to native code, which reads them as immutable for the whole call: a view of
 * shared memory, which another thread can change meanwhile, is copied.
 */
export function ownedBytes(bytes: Uint8Array): Uint8Array {
  return bytes.buffer instanceof SharedArrayBuffer ? Uint8Array.from(bytes) : bytes;
}
