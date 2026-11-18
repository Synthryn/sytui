/** Success arm shared by every `{ ok, value } | { ok, error }` result union in `src`. */
export function success<Value>(value: Value): Readonly<{ ok: true; value: Value }> {
  return Object.freeze({ ok: true as const, value });
}

/** Failure arm shared by every `{ ok, value } | { ok, error }` result union in `src`. */
export function failure<ErrorValue>(error: ErrorValue): Readonly<{ ok: false; error: ErrorValue }> {
  return Object.freeze({ ok: false as const, error });
}
