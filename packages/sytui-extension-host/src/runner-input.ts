import type { ComponentCapabilityGrant } from "./contracts.ts";

/**
 * Copy runner-owned arrays without invoking an iterator or an array method.
 * Admission records are value-only, but their copies cross into executable
 * runner code and must not retain a host-owned array or consult a mutable
 * prototype.
 */
export function copyRunnerStringList(values: readonly string[]): string[] {
  const length = readArrayLength(values);
  const output: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const value = readArrayElement(values, index);
    if (typeof value !== "string") {
      throw new TypeError("Component runner list contains a non-string value");
    }
    setArrayElement(output, index, value);
  }
  return output;
}

/** Copy scoped grants as fresh records without invoking map/spread hooks. */
export function copyRunnerCapabilityScopes(
  values: readonly ComponentCapabilityGrant[],
): ComponentCapabilityGrant[] {
  const length = readArrayLength(values);
  const output: ComponentCapabilityGrant[] = [];
  for (let index = 0; index < length; index += 1) {
    const value = readArrayElement(values, index);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new TypeError("Component runner capability scope is malformed");
    }
    const capability = readDataProperty(value, "capability");
    const scope = readDataProperty(value, "scope");
    if (typeof capability !== "string" || scope !== "instance") {
      throw new TypeError("Component runner capability scope is malformed");
    }
    setArrayElement(output, index, { capability, scope });
  }
  return output;
}

function readArrayLength(values: object): number {
  const descriptor = Object.getOwnPropertyDescriptor(values, "length");
  const length: unknown =
    descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) {
    throw new TypeError("Component runner list length is malformed");
  }
  return length;
}

function readArrayElement(values: object, index: number): unknown {
  return readDataProperty(values, String(index));
}

function setArrayElement<Value>(output: Value[], index: number, value: Value): void {
  Object.defineProperty(output, String(index), {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
}

function readDataProperty(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
    throw new TypeError("Component runner value contains an accessor or sparse element");
  }
  const property: unknown = descriptor.value;
  return property;
}
