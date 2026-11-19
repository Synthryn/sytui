import { types as nodeTypes } from "node:util";
import { UINT64_MAX } from "./host-node-contracts.ts";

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
    // A throwing descriptor trap means the value does not have the expected own data fields.
    return false;
  }
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isNonProxyRecord(value) && typeof value.then === "function";
}

export function isUint64String(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 20 || !/^(?:0|[1-9][0-9]*)$/u.test(value)) {
    return false;
  }
  try {
    return BigInt(value) <= UINT64_MAX;
  } catch {
    // Defensive: BigInt rejects anything the digit pattern above did not already exclude.
    return false;
  }
}
