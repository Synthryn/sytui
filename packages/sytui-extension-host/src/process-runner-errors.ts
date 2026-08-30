import { isNativeError } from "node:util/types";

export function toError(cause: unknown, fallback: string): Error {
  return isNativeError(cause) ? cause : new Error(fallback, { cause });
}

export function aggregateErrorCauses(cause: AggregateError): readonly Error[] {
  let errors: unknown;
  try {
    errors = cause.errors;
  } catch {
    return [toError(cause, "Component cleanup failed")];
  }
  if (!Array.isArray(errors)) return [toError(errors, "Component cleanup failed")];
  return errors.map((error) => toError(error, "Component cleanup failed"));
}
