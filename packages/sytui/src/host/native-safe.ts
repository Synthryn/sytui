import { isNativeError } from "../native-safe.ts";

export function nativeFailure(value: unknown, fallback = "native operation failed"): Error {
  return isNativeError(value) ? value : new Error(fallback, { cause: value });
}

export function nativeFailureMessage(value: unknown, fallback: string): string {
  if (!isNativeError(value)) return fallback;
  try {
    return typeof value.message === "string" && value.message.length > 0 ? value.message : fallback;
  } catch {
    return fallback;
  }
}
