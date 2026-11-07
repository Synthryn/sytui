import { isNativeError } from "node:util/types";

export function toError(cause: unknown, fallback: string): Error {
  return isNativeError(cause) ? cause : new Error(fallback, { cause });
}
