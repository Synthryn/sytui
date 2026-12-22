export function success<Value>(value: Value): Readonly<{ ok: true; value: Value }> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<ErrorValue>(error: ErrorValue): Readonly<{ ok: false; error: ErrorValue }> {
  return Object.freeze({ ok: false as const, error });
}
