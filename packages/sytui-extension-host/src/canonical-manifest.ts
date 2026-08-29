import { encodeUtf8, sha256Hex } from "./trusted-bytes.ts";

const REFLECT_APPLY = Reflect.apply;
const REFLECT_OWN_KEYS = Reflect.ownKeys;
const STRING = String;
const ARRAY_IS_ARRAY = Array.isArray;
const JSON_STRINGIFY = JSON.stringify;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object | null = Object.getPrototypeOf;
const OBJECT_KEYS = Object.keys;
const OBJECT_HAS_OWN = Object.hasOwn;
const NUMBER_IS_FINITE = Number.isFinite;
const NUMBER_IS_INTEGER = Number.isInteger;
const NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;

/** Hash the detached manifest without consulting mutable realm methods. */
export function canonicalManifestDigest(manifest: unknown): string | null {
  try {
    return sha256Hex(encodeUtf8(serializeCanonicalValue(manifest)));
  } catch {
    return null;
  }
}

function serializeCanonicalValue(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return serializeCanonicalPrimitive(value);
  }
  if (typeof value === "number") {
    if (!NUMBER_IS_FINITE(value) || (NUMBER_IS_INTEGER(value) && !NUMBER_IS_SAFE_INTEGER(value))) {
      throw new TypeError("admitted Component manifest contains an unsafe number");
    }
    return serializeCanonicalPrimitive(value);
  }
  if (typeof value !== "object") throw new TypeError("admitted Component manifest is not JSON");
  if (ARRAY_IS_ARRAY(value)) return serializeCanonicalArray(value);
  if (OBJECT_GET_PROTOTYPE_OF(value) !== null) {
    throw new TypeError("admitted Component manifest object is not detached");
  }
  return serializeCanonicalObject(value);
}

function serializeCanonicalPrimitive(value: null | boolean | number | string): string {
  const serialized: unknown = REFLECT_APPLY(JSON_STRINGIFY, undefined, [value]);
  if (typeof serialized !== "string") {
    throw new TypeError("admitted Component manifest primitive did not serialize");
  }
  return serialized;
}

function serializeCanonicalArray(value: object): string {
  const lengthDescriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, "length");
  const lengthValue: unknown = lengthDescriptor?.value;
  if (
    lengthDescriptor === undefined ||
    !OBJECT_HAS_OWN(lengthDescriptor, "value") ||
    typeof lengthValue !== "number" ||
    !NUMBER_IS_SAFE_INTEGER(lengthValue) ||
    lengthValue < 0
  ) {
    throw new TypeError("admitted Component manifest array length is invalid");
  }
  const ownKeys = REFLECT_APPLY(REFLECT_OWN_KEYS, undefined, [value]);
  const enumerableKeys = REFLECT_APPLY(OBJECT_KEYS, undefined, [value]);
  if (ownKeys.length !== lengthValue + 1 || enumerableKeys.length !== lengthValue) {
    throw new TypeError("admitted Component manifest array shape is invalid");
  }
  const entries: string[] = [];
  for (let index = 0; index < lengthValue; index += 1) {
    const key = enumerableKeys[index];
    const expectedKey = REFLECT_APPLY(STRING, undefined, [index]);
    if (key !== expectedKey) {
      throw new TypeError("admitted Component manifest array slot is invalid");
    }
    entries[index] = serializeCanonicalValue(readCanonicalDataProperty(value, expectedKey));
  }
  return `[${joinStrings(entries, ",")}]`;
}

function serializeCanonicalObject(value: object): string {
  const ownKeys = REFLECT_APPLY(REFLECT_OWN_KEYS, undefined, [value]);
  const enumerableKeys = REFLECT_APPLY(OBJECT_KEYS, undefined, [value]);
  if (ownKeys.length !== enumerableKeys.length) {
    throw new TypeError("admitted Component manifest object shape is invalid");
  }
  for (let index = 0; index < ownKeys.length; index += 1) {
    if (typeof ownKeys[index] !== "string") {
      throw new TypeError("admitted Component manifest object key is invalid");
    }
  }
  const keys = sortCanonicalKeys(enumerableKeys);
  const entries: string[] = [];
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    if (key === undefined) throw new TypeError("admitted Component manifest object key is missing");
    entries[index] = `${serializeCanonicalPrimitive(key)}:${serializeCanonicalValue(
      readCanonicalDataProperty(value, key),
    )}`;
  }
  return `{${joinStrings(entries, ",")}}`;
}

function readCanonicalDataProperty(value: object, key: string): unknown {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
  if (
    descriptor === undefined ||
    !OBJECT_HAS_OWN(descriptor, "value") ||
    (OBJECT_HAS_OWN(descriptor, "get") && descriptor.get !== undefined) ||
    (OBJECT_HAS_OWN(descriptor, "set") && descriptor.set !== undefined) ||
    descriptor.enumerable !== true
  ) {
    throw new TypeError("admitted Component manifest accessor is invalid");
  }
  return descriptor.value;
}

function sortCanonicalKeys(values: readonly string[]): readonly string[] {
  const sorted: string[] = [];
  for (let valueIndex = 0; valueIndex < values.length; valueIndex += 1) {
    const value = values[valueIndex];
    if (value === undefined) throw new TypeError("admitted Component manifest key is missing");
    let insertAt = 0;
    while (insertAt < sorted.length && (sorted[insertAt] ?? "") < value) insertAt += 1;
    for (let shift = sorted.length; shift > insertAt; shift -= 1) {
      sorted[shift] = sorted[shift - 1] ?? "";
    }
    sorted[insertAt] = value;
  }
  return sorted;
}

function joinStrings(values: readonly string[], separator: string): string {
  let output = "";
  for (let index = 0; index < values.length; index += 1) {
    if (index > 0) output += separator;
    output += values[index] ?? "";
  }
  return output;
}
