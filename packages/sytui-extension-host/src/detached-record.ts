import type { JsonObject, JsonValue } from "@sytui/spec";

const ARRAY_CONSTRUCTOR = Array;
const ARRAY_IS_ARRAY = Array.isArray;
const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object | null = Object.getPrototypeOf;
const OBJECT_HAS_OWN = Object.hasOwn;
const OBJECT_KEYS = Object.keys;
const OBJECT_PREVENT_EXTENSIONS = Object.preventExtensions;
const OBJECT_SET_PROTOTYPE_OF = Object.setPrototypeOf;
const OBJECT_PROTOTYPE = Object.prototype;
const REFLECT_OWN_KEYS = Reflect.ownKeys;
const REFLECT_APPLY = Reflect.apply;
const NUMBER_IS_FINITE = Number.isFinite;
const NUMBER_IS_INTEGER = Number.isInteger;
const NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const STRING = String;
const STRING_CHAR_CODE_AT = String.prototype["charCodeAt"];
const WEAK_SET_CONSTRUCTOR = WeakSet;

type CapturedMethod<Receiver, Argument, Result> = (this: Receiver, argument: Argument) => Result;

const WEAK_SET_ADD = captureMethod<WeakSet<object>, object, WeakSet<object>>(
  WeakSet.prototype,
  "add",
);
const WEAK_SET_DELETE = captureMethod<WeakSet<object>, object, boolean>(
  WeakSet.prototype,
  "delete",
);
const WEAK_SET_HAS = captureMethod<WeakSet<object>, object, boolean>(WeakSet.prototype, "has");

const MAX_JSON_DEPTH = 512;
const MAX_JSON_CONTAINER_ENTRIES = 1_048_576;
const MAX_JSON_TRAVERSAL_NODES = 1_048_576;
const MAX_JSON_STRING_CODE_UNITS = 16_777_216;

/** A value copied with only own data descriptors and host-owned records. */
export type DetachedJsonResult =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false };

/** Sentinel returned when a property is absent or is not a data descriptor. */
export const MISSING_DATA_PROPERTY = Symbol("sytui.missing-data-property");

interface TraversalBudget {
  remainingNodes: number;
}

/**
 * Copy a boundary value without invoking caller getters, iterators, or
 * Object.freeze. The returned records use non-writable own descriptors.
 */
export function detachJsonValue(value: unknown): DetachedJsonResult {
  try {
    return {
      ok: true,
      value: normalizeValue(value, new WEAK_SET_CONSTRUCTOR(), 0, {
        remainingNodes: MAX_JSON_TRAVERSAL_NODES,
      }),
    };
  } catch {
    return { ok: false };
  }
}

export function readDataProperty(value: object, key: PropertyKey): unknown {
  try {
    const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
    if (
      descriptor === undefined ||
      !hasOwn(descriptor, "value") ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      return MISSING_DATA_PROPERTY;
    }
    return descriptor.value;
  } catch {
    return MISSING_DATA_PROPERTY;
  }
}

/** Check exact own string keys without consulting inherited or accessor values. */
export function hasExactDataKeys(
  value: object,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  try {
    const keys = OBJECT_KEYS(value);
    if (keys.length < required.length || keys.length > required.length + optional.length) {
      return false;
    }
    for (let index = 0; index < required.length; index += 1) {
      const key = required[index];
      if (key === undefined || !hasOwn(value, key)) return false;
    }
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      if (key === undefined) return false;
      if (!containsString(required, key) && !containsString(optional, key)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isDetachedArray(value: object): value is readonly JsonValue[] {
  return ARRAY_IS_ARRAY(value);
}

/** Construct a record whose fields cannot be changed through the public realm. */
export function immutableRecord<Value extends object>(
  entries: readonly (readonly [PropertyKey, unknown])[],
  _type?: (value: Value) => Value,
): Value;
export function immutableRecord(
  entries: readonly (readonly [PropertyKey, unknown])[],
): Readonly<Record<PropertyKey, unknown>> {
  const output: Record<PropertyKey, unknown> = {};
  OBJECT_SET_PROTOTYPE_OF(output, null);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    defineImmutableProperty(output, entry[0], entry[1], true);
  }
  OBJECT_PREVENT_EXTENSIONS(output);
  return output;
}

/** Construct an array with non-writable own slots and length. */
export function immutableArray<Value>(values: readonly Value[]): readonly Value[] {
  const output = new ARRAY_CONSTRUCTOR<Value>();
  for (let index = 0; index < values.length; index += 1) {
    defineImmutableProperty(output, STRING(index), values[index], true);
  }
  defineImmutableProperty(output, "length", values.length, false);
  OBJECT_PREVENT_EXTENSIONS(output);
  return output;
}

function normalizeValue(
  value: unknown,
  active: WeakSet<object>,
  depth: number,
  budget: TraversalBudget,
): JsonValue {
  if (budget.remainingNodes <= 0 || depth > MAX_JSON_DEPTH) throw new Error("JSON limit");
  budget.remainingNodes -= 1;
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    if (typeof value === "string") assertUnicode(value);
    return value;
  }
  if (typeof value === "number") {
    if (!NUMBER_IS_FINITE(value) || (NUMBER_IS_INTEGER(value) && !NUMBER_IS_SAFE_INTEGER(value))) {
      throw new Error("JSON number");
    }
    return value;
  }
  if (typeof value !== "object" || value === null) throw new Error("JSON value");
  if (REFLECT_APPLY(WEAK_SET_HAS, active, [value])) throw new Error("JSON cycle");

  const arrayValue = ARRAY_IS_ARRAY(value);
  if (!arrayValue) {
    const prototype = OBJECT_GET_PROTOTYPE_OF(value);
    if (prototype !== OBJECT_PROTOTYPE && prototype !== null) throw new Error("JSON object");
  }
  REFLECT_APPLY(WEAK_SET_ADD, active, [value]);
  try {
    return arrayValue
      ? normalizeArray(value, active, depth, budget)
      : normalizeObject(value, active, depth, budget);
  } finally {
    REFLECT_APPLY(WEAK_SET_DELETE, active, [value]);
  }
}

function normalizeArray(
  value: object,
  active: WeakSet<object>,
  depth: number,
  budget: TraversalBudget,
): readonly JsonValue[] {
  const lengthDescriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, "length");
  if (
    lengthDescriptor === undefined ||
    !hasOwn(lengthDescriptor, "value") ||
    typeof lengthDescriptor.value !== "number" ||
    !NUMBER_IS_SAFE_INTEGER(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_JSON_CONTAINER_ENTRIES
  ) {
    throw new Error("JSON array length");
  }
  const length = lengthDescriptor.value;
  const keys = REFLECT_OWN_KEYS(value);
  if (keys.length !== length + 1) throw new Error("JSON array slots");
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    if (key === undefined) throw new Error("JSON object key");
    if (key === "length") continue;
    if (typeof key !== "string" || !isCanonicalArrayIndex(key, length)) {
      throw new Error("JSON array key");
    }
  }
  const output = new ARRAY_CONSTRUCTOR<JsonValue>();
  for (let index = 0; index < length; index += 1) {
    const child = readDataProperty(value, STRING(index));
    if (child === MISSING_DATA_PROPERTY) throw new Error("JSON array accessor");
    defineImmutableProperty(
      output,
      STRING(index),
      normalizeValue(child, active, depth + 1, budget),
      true,
    );
  }
  defineImmutableProperty(output, "length", length, false);
  OBJECT_PREVENT_EXTENSIONS(output);
  return output;
}

function normalizeObject(
  value: object,
  active: WeakSet<object>,
  depth: number,
  budget: TraversalBudget,
): JsonObject {
  const keys = REFLECT_OWN_KEYS(value);
  if (keys.length > MAX_JSON_CONTAINER_ENTRIES) throw new Error("JSON object size");
  const output: Record<string, JsonValue> = {};
  OBJECT_SET_PROTOTYPE_OF(output, null);
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    if (key === undefined) throw new Error("JSON object key");
    if (typeof key !== "string") throw new Error("JSON symbol key");
    const child = readDataProperty(value, key);
    const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
    if (descriptor === undefined || !descriptor.enumerable || child === MISSING_DATA_PROPERTY) {
      throw new Error("JSON object accessor");
    }
    assertUnicode(key);
    defineImmutableProperty(output, key, normalizeValue(child, active, depth + 1, budget), true);
  }
  OBJECT_PREVENT_EXTENSIONS(output);
  return output;
}

function defineImmutableProperty(
  target: object,
  key: PropertyKey,
  value: unknown,
  enumerable: boolean,
): void {
  OBJECT_DEFINE_PROPERTY(target, key, {
    configurable: false,
    enumerable,
    value,
    writable: false,
  });
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return OBJECT_HAS_OWN(value, key);
}

function containsString(values: readonly string[], candidate: string): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] === candidate) return true;
  }
  return false;
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  if (key.length === 0) return false;
  let value = 0;
  for (let index = 0; index < key.length; index += 1) {
    const code = REFLECT_APPLY(STRING_CHAR_CODE_AT, key, [index]);
    if (code < 0x30 || code > 0x39 || (index === 0 && code === 0x30 && key.length > 1)) {
      return false;
    }
    value = value * 10 + code - 0x30;
    if (!NUMBER_IS_SAFE_INTEGER(value) || value >= length) {
      return false;
    }
  }
  return REFLECT_APPLY(STRING, undefined, [value]) === key;
}

function assertUnicode(value: string): void {
  if (value.length > MAX_JSON_STRING_CODE_UNITS) throw new Error("JSON string length");
  for (let index = 0; index < value.length; index += 1) {
    const code = REFLECT_APPLY(STRING_CHAR_CODE_AT, value, [index]);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = REFLECT_APPLY(STRING_CHAR_CODE_AT, value, [index + 1]);
      if (next < 0xdc00 || next > 0xdfff) throw new Error("JSON unicode");
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error("JSON unicode");
    }
  }
}

function captureMethod<Receiver, Argument, Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Argument, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (descriptor === undefined || !hasOwn(descriptor, "value")) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Argument, Result>(candidate)) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  return candidate;
}

function isCapturedMethod<Receiver, Argument, Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Argument, Result> {
  return typeof value === "function";
}
