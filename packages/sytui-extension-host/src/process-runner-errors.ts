export function toError(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(fallback, { cause });
}

export function aggregateErrorCauses(cause: AggregateError): readonly Error[] {
  const errors: unknown = cause.errors;
  if (!isUnknownArray(errors)) return [toError(errors, "Component cleanup failed")];
  return errors.map((error) => toError(error, "Component cleanup failed"));
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}
