import type { ComponentCapabilityGrant } from "./contracts.ts";

const REFLECT_APPLY = Reflect.apply;
const ARRAY_IS_ARRAY = Array["isArray"];
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object["getOwnPropertyDescriptor"];
const OBJECT_HAS_OWN = Object["hasOwn"];
const OBJECT_DEFINE_PROPERTY = Object["defineProperty"];
const NUMBER_IS_SAFE_INTEGER = Number["isSafeInteger"];
const STRING = String;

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
    if (
      typeof value !== "object" ||
      value === null ||
      REFLECT_APPLY(ARRAY_IS_ARRAY, undefined, [value])
    ) {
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
  const descriptor = REFLECT_APPLY(OBJECT_GET_OWN_PROPERTY_DESCRIPTOR, undefined, [
    values,
    "length",
  ]);
  const length: unknown =
    descriptor !== undefined && REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"])
      ? descriptor.value
      : undefined;
  if (
    typeof length !== "number" ||
    !REFLECT_APPLY(NUMBER_IS_SAFE_INTEGER, undefined, [length]) ||
    length < 0
  ) {
    throw new TypeError("Component runner list length is malformed");
  }
  return length;
}

function readArrayElement(values: object, index: number): unknown {
  return readDataProperty(values, REFLECT_APPLY(STRING, undefined, [index]));
}

function setArrayElement<Value>(output: Value[], index: number, value: Value): void {
  REFLECT_APPLY(OBJECT_DEFINE_PROPERTY, undefined, [
    output,
    REFLECT_APPLY(STRING, undefined, [index]),
    { configurable: true, enumerable: true, value, writable: true },
  ]);
}

function readDataProperty(value: object, key: string): unknown {
  const descriptor = REFLECT_APPLY(OBJECT_GET_OWN_PROPERTY_DESCRIPTOR, undefined, [value, key]);
  if (
    descriptor === undefined ||
    !REFLECT_APPLY(OBJECT_HAS_OWN, undefined, [descriptor, "value"])
  ) {
    throw new TypeError("Component runner value contains an accessor or sparse element");
  }
  const property: unknown = descriptor.value;
  return property;
}
