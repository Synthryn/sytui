import { types as nodeTypes } from "node:util";

export function isNonProxyRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    !nodeTypes.isProxy(value) &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

export function hasExactOwnDataProperties(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  try {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== expected.length ||
      keys.some((key) => typeof key !== "string" || !expected.includes(key))
    ) {
      return false;
    }
    return expected.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor !== undefined && "value" in descriptor && descriptor.enumerable === true;
    });
  } catch {
    // A value that cannot be inspected does not have the expected data fields.
    return false;
  }
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isNonProxyRecord(value) && typeof value.then === "function";
}
