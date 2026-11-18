import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";

const ORIGINAL_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const CANONICAL_HASH_CHUNK_SIZE = 8_192;
const MAX_JSON_DEPTH = 512;
const MAX_JSON_CONTAINER_ENTRIES = 1_048_576;
const MAX_JSON_TRAVERSAL_NODES = 1_048_576;
const MAX_CANONICAL_STRING_CACHE_ENTRIES = 256;
const MAX_NATIVE_CANONICAL_ENTRIES = 32;
const MAX_NATIVE_CANONICAL_STRING_LENGTH = 256;
const MAX_NATIVE_CANONICAL_NODES = 256;

interface CanonicalHashSink {
  write(value: string): void;
}

interface CanonicalHashBudget {
  remainingNodes: number;
}

interface CanonicalObjectEntry {
  readonly key: string;
  readonly value: unknown;
}

class CanonicalHashWriter implements CanonicalHashSink {
  readonly #hash: ReturnType<typeof createHash>;
  #buffer = "";

  constructor(hash: ReturnType<typeof createHash>) {
    this.#hash = hash;
  }

  write(value: string): void {
    if (value.length === 0) return;
    if (this.#buffer.length + value.length <= CANONICAL_HASH_CHUNK_SIZE) {
      this.#buffer += value;
      return;
    }
    let start = 0;
    while (start < value.length) {
      if (this.#buffer.length === CANONICAL_HASH_CHUNK_SIZE) this.#flush();
      let end = Math.min(start + CANONICAL_HASH_CHUNK_SIZE - this.#buffer.length, value.length);
      if (
        end < value.length &&
        isHighSurrogate(value.charCodeAt(end - 1)) &&
        isLowSurrogate(value.charCodeAt(end))
      ) {
        end -= 1;
      }
      if (end === start) {
        this.#flush();
        continue;
      }
      this.#buffer += value.slice(start, end);
      start = end;
    }
  }

  finish(): void {
    this.#flush();
  }

  #flush(): void {
    if (this.#buffer.length === 0) return;
    this.#hash.update(this.#buffer, "utf8");
    this.#buffer = "";
  }
}

/** Hash canonical JSON with bounded output buffering and no full JSON string. */
export function sha256CanonicalJson(value: unknown): string {
  const hash = createHash("sha256");
  const writer = new CanonicalHashWriter(hash);
  const stringCache = new Map<string, string>();
  writeCanonicalJson(
    value,
    writer,
    new Set(),
    0,
    {
      remainingNodes: MAX_JSON_TRAVERSAL_NODES,
    },
    stringCache,
  );
  writer.finish();
  return hash.digest("hex");
}

function writeCanonicalJson(
  value: unknown,
  writer: CanonicalHashSink,
  active: Set<object>,
  depth: number,
  budget: CanonicalHashBudget,
  stringCache: Map<string, string>,
): void {
  if (budget.remainingNodes <= 0 || depth > MAX_JSON_DEPTH) {
    throw canonicalHashValidationError("JSON value exceeds the canonical hash limit");
  }
  budget.remainingNodes -= 1;
  if (value === null || typeof value === "boolean") {
    writer.write(JSON.stringify(value));
    return;
  }
  if (typeof value === "number") {
    const serialized = JSON.stringify(value);
    if (
      !Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value)) ||
      serialized === undefined
    ) {
      throw canonicalHashValidationError("JSON number is not canonical");
    }
    writer.write(serialized);
    return;
  }
  if (typeof value === "string") {
    assertCanonicalHashUnicode(value);
    writeCanonicalString(value, writer, stringCache);
    return;
  }
  if (typeof value !== "object" || value === null || isProxy(value)) {
    throw canonicalHashValidationError("JSON value is not a plain, acyclic value");
  }
  if (active.has(value)) throw canonicalHashValidationError("JSON value is cyclic");
  const arrayValue = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (
    arrayValue
      ? prototype !== Array.prototype && prototype !== null
      : prototype !== Object.prototype && prototype !== null
  ) {
    throw canonicalHashValidationError("JSON value has a non-plain prototype");
  }
  active.add(value);
  try {
    if (arrayValue) writeCanonicalArray(value, writer, active, depth, budget, stringCache);
    else writeCanonicalObject(value, writer, active, depth, budget, stringCache);
  } finally {
    active.delete(value);
  }
}

function writeCanonicalArray(
  value: object,
  writer: CanonicalHashSink,
  active: Set<object>,
  depth: number,
  budget: CanonicalHashBudget,
  stringCache: Map<string, string>,
): void {
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_JSON_CONTAINER_ENTRIES
  ) {
    throw canonicalHashValidationError("JSON array length is not canonical");
  }
  const length = lengthDescriptor.value;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1) {
    throw canonicalHashValidationError("JSON array is sparse or has extra fields");
  }
  for (const key of keys) {
    if (key !== "length" && (typeof key !== "string" || !isCanonicalArrayIndex(key, length))) {
      throw canonicalHashValidationError("JSON array contains a non-index field");
    }
  }
  writer.write("[");
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor) ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      throw canonicalHashValidationError("JSON array contains an accessor or missing field");
    }
    if (index > 0) writer.write(",");
    writeCanonicalJson(descriptor.value, writer, active, depth + 1, budget, stringCache);
  }
  writer.write("]");
}

/** Canonical text of a frozen object whose values are all primitives; such an object never changes. */
interface FrozenLeafText {
  readonly text: string;
  readonly nodes: number;
}

/** Forwards text and keeps a copy only while it stays small enough to cache. */
class CapturedText implements CanonicalHashSink {
  text: string | null = "";
  readonly #inner: CanonicalHashSink;

  constructor(inner: CanonicalHashSink) {
    this.#inner = inner;
  }

  write(value: string): void {
    this.#inner.write(value);
    if (this.text === null) return;
    this.text += value;
    if (this.text.length > MAX_NATIVE_CANONICAL_STRING_LENGTH) this.text = null;
  }
}

const frozenLeafTexts = new WeakMap<object, FrozenLeafText>();

// Interned frame cells repeat thousands of times per frame; replaying their text skips key and descriptor checks.
function writeCanonicalObject(
  value: object,
  writer: CanonicalHashSink,
  active: Set<object>,
  depth: number,
  budget: CanonicalHashBudget,
  stringCache: Map<string, string>,
): void {
  if (!Object.isFrozen(value)) {
    writeUncachedCanonicalObject(value, writer, active, depth, budget, stringCache);
    return;
  }
  const known = frozenLeafTexts.get(value);
  if (known !== undefined) {
    if (budget.remainingNodes < known.nodes) {
      throw canonicalHashValidationError("JSON value exceeds the canonical hash limit");
    }
    budget.remainingNodes -= known.nodes;
    writer.write(known.text);
    return;
  }
  const nodesBefore = budget.remainingNodes;
  const capture = new CapturedText(writer);
  writeUncachedCanonicalObject(value, capture, active, depth, budget, stringCache);
  if (capture.text !== null && Object.values(value).every(isCanonicalPrimitive)) {
    frozenLeafTexts.set(value, { text: capture.text, nodes: nodesBefore - budget.remainingNodes });
  }
}

function writeUncachedCanonicalObject(
  value: object,
  writer: CanonicalHashSink,
  active: Set<object>,
  depth: number,
  budget: CanonicalHashBudget,
  stringCache: Map<string, string>,
): void {
  const sortedKeys: string[] = [];
  const values: unknown[] = [];
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length > MAX_JSON_CONTAINER_ENTRIES) {
    throw canonicalHashValidationError("JSON object is too large");
  }
  for (const key of ownKeys) {
    if (typeof key !== "string") {
      throw canonicalHashValidationError("JSON object contains a symbol");
    }
    assertCanonicalHashUnicode(key);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor) ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      throw canonicalHashValidationError("JSON object contains an accessor or hidden field");
    }
    sortedKeys.push(key);
    values.push(descriptor.value);
  }
  let sorted = true;
  for (let index = 1; index < sortedKeys.length; index += 1) {
    const previous = sortedKeys[index - 1];
    const current = sortedKeys[index];
    if (previous === undefined || current === undefined) {
      throw new Error("canonical JSON key missing");
    }
    if (compareUtf16(previous, current) >= 0) {
      sorted = false;
      break;
    }
  }
  const nativeNodeCount = nativeCanonicalNodeCount(sortedKeys, values);
  if (nativeNodeCount !== undefined) {
    if (budget.remainingNodes < nativeNodeCount) {
      throw canonicalHashValidationError("JSON value exceeds the canonical hash limit");
    }
    budget.remainingNodes -= nativeNodeCount;
    const nativeValue = sorted ? value : nativeCanonicalObject(sortedKeys, values);
    const encoded = JSON.stringify(nativeValue);
    if (encoded === undefined) throw new Error("canonical JSON object did not serialize");
    writer.write(encoded);
    return;
  }
  if (sorted && values.every(isCanonicalPrimitive)) {
    writer.write("{");
    for (let index = 0; index < sortedKeys.length; index += 1) {
      if (index > 0) writer.write(",");
      const key = sortedKeys[index];
      if (key === undefined) throw new Error("canonical JSON key missing");
      writeCanonicalString(key, writer, stringCache);
      writer.write(":");
      writeCanonicalPrimitive(values[index], writer, budget, stringCache);
    }
    writer.write("}");
    return;
  }
  writer.write("{");
  if (sorted) {
    for (let index = 0; index < sortedKeys.length; index += 1) {
      if (index > 0) writer.write(",");
      const key = sortedKeys[index];
      if (key === undefined) throw new Error("canonical JSON key missing");
      writeCanonicalString(key, writer, stringCache);
      writer.write(":");
      writeCanonicalJson(values[index], writer, active, depth + 1, budget, stringCache);
    }
  } else {
    const entries: CanonicalObjectEntry[] = sortedKeys.map((key, index) => ({
      key,
      value: values[index],
    }));
    entries.sort((left, right) => compareUtf16(left.key, right.key));
    for (let index = 0; index < entries.length; index += 1) {
      if (index > 0) writer.write(",");
      const entry = entries[index];
      if (entry === undefined) throw new Error("canonical JSON object entry is missing");
      writeCanonicalString(entry.key, writer, stringCache);
      writer.write(":");
      writeCanonicalJson(entry.value, writer, active, depth + 1, budget, stringCache);
    }
  }
  writer.write("}");
}

function isCanonicalPrimitive(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  );
}

function nativeCanonicalNodeCount(
  keys: readonly string[],
  values: readonly unknown[],
): number | undefined {
  if (Object.getOwnPropertyDescriptor !== ORIGINAL_GET_OWN_PROPERTY_DESCRIPTOR) return undefined;
  if (hasNativeJsonHook() || keys.length > MAX_NATIVE_CANONICAL_ENTRIES) return undefined;
  for (const key of keys) {
    if (key.length > MAX_NATIVE_CANONICAL_STRING_LENGTH || isNativeJsonIntegerKey(key)) {
      return undefined;
    }
  }
  let nodes = 0;
  for (const value of values) {
    const childNodes = nativeCanonicalChildNodeCount(value);
    if (childNodes === undefined || nodes + childNodes > MAX_NATIVE_CANONICAL_NODES) {
      return undefined;
    }
    nodes += childNodes;
  }
  return nodes;
}

function nativeCanonicalObject(
  keys: readonly string[],
  values: readonly unknown[],
): { [key: string]: unknown } {
  const output: { [key: string]: unknown } = {};
  Object.setPrototypeOf(output, null);
  const entries: CanonicalObjectEntry[] = keys.map((key, index) => ({
    key,
    value: values[index],
  }));
  entries.sort((left, right) => compareUtf16(left.key, right.key));
  for (const entry of entries) {
    output[entry.key] = entry.value;
  }
  return output;
}

function isNativeJsonIntegerKey(key: string): boolean {
  const first = key.charCodeAt(0);
  if (first < 48 || first > 57) return false;
  if (!/^(0|[1-9][0-9]*)$/u.test(key)) return false;
  const value = Number(key);
  return Number.isSafeInteger(value) && value >= 0 && value < 4_294_967_295;
}

function hasNativeJsonHook(): boolean {
  return (
    ORIGINAL_GET_OWN_PROPERTY_DESCRIPTOR(Object.prototype, "toJSON") !== undefined ||
    ORIGINAL_GET_OWN_PROPERTY_DESCRIPTOR(Array.prototype, "toJSON") !== undefined
  );
}

function nativeCanonicalChildNodeCount(value: unknown): number | undefined {
  const primitiveNodes = nativeCanonicalPrimitiveNodeCount(value);
  if (primitiveNodes !== undefined) return primitiveNodes;
  if (typeof value !== "object" || isProxy(value) || !Array.isArray(value)) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Array.prototype && prototype !== null) return undefined;
  return nativeCanonicalArrayNodeCount(value);
}

function nativeCanonicalPrimitiveNodeCount(value: unknown): number | undefined {
  if (value === null || typeof value === "boolean") return 1;
  if (typeof value === "number") {
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))
      ? 1
      : undefined;
  }
  if (typeof value !== "string") return undefined;
  if (value.length > MAX_NATIVE_CANONICAL_STRING_LENGTH) return undefined;
  assertCanonicalHashUnicode(value);
  return 1;
}

function nativeCanonicalArrayNodeCount(value: object): number | undefined {
  const keys = Reflect.ownKeys(value);
  const lengthDescriptor = ORIGINAL_GET_OWN_PROPERTY_DESCRIPTOR(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_NATIVE_CANONICAL_ENTRIES ||
    keys.length !== lengthDescriptor.value + 1
  ) {
    return undefined;
  }
  const length = lengthDescriptor.value;
  for (const key of keys) {
    if (key !== "length" && (typeof key !== "string" || !isCanonicalArrayIndex(key, length))) {
      return undefined;
    }
  }
  for (let index = 0; index < length; index += 1) {
    const descriptor = ORIGINAL_GET_OWN_PROPERTY_DESCRIPTOR(value, String(index));
    if (!isNativeCanonicalDataDescriptor(descriptor)) return undefined;
    if (!isCanonicalPrimitive(descriptor.value)) return undefined;
    if (typeof descriptor.value === "string") {
      if (descriptor.value.length > MAX_NATIVE_CANONICAL_STRING_LENGTH) return undefined;
      assertCanonicalHashUnicode(descriptor.value);
    }
    if (
      typeof descriptor.value === "number" &&
      (!Number.isFinite(descriptor.value) ||
        (Number.isInteger(descriptor.value) && !Number.isSafeInteger(descriptor.value)))
    ) {
      return undefined;
    }
  }
  return length + 1;
}

function isNativeCanonicalDataDescriptor(
  descriptor: PropertyDescriptor | undefined,
): descriptor is PropertyDescriptor & { readonly value: unknown } {
  return (
    descriptor !== undefined &&
    descriptor.enumerable === true &&
    "value" in descriptor &&
    descriptor.get === undefined &&
    descriptor.set === undefined
  );
}

function writeCanonicalPrimitive(
  value: unknown,
  writer: CanonicalHashSink,
  budget: CanonicalHashBudget,
  stringCache: Map<string, string>,
): void {
  if (budget.remainingNodes <= 0) {
    throw canonicalHashValidationError("JSON value exceeds the canonical hash limit");
  }
  budget.remainingNodes -= 1;
  if (value === null || typeof value === "boolean") {
    writer.write(JSON.stringify(value));
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw canonicalHashValidationError("JSON number is not canonical");
    }
    writer.write(JSON.stringify(value));
    return;
  }
  if (typeof value === "string") {
    assertCanonicalHashUnicode(value);
    writeCanonicalString(value, writer, stringCache);
    return;
  }
  throw canonicalHashValidationError("JSON value is not a primitive");
}

function writeCanonicalString(
  value: string,
  writer: CanonicalHashSink,
  stringCache: Map<string, string>,
): void {
  if (value.length <= CANONICAL_HASH_CHUNK_SIZE) {
    const cached = stringCache.get(value);
    if (cached !== undefined) {
      writer.write(cached);
      return;
    }
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error("canonical JSON string did not serialize");
    if (stringCache.size < MAX_CANONICAL_STRING_CACHE_ENTRIES) stringCache.set(value, encoded);
    writer.write(encoded);
    return;
  }
  writer.write('"');
  for (let start = 0; start < value.length;) {
    let end = Math.min(start + CANONICAL_HASH_CHUNK_SIZE, value.length);
    if (
      end < value.length &&
      isHighSurrogate(value.charCodeAt(end - 1)) &&
      isLowSurrogate(value.charCodeAt(end))
    ) {
      end -= 1;
    }
    if (end === start) {
      end += 1;
      if (isHighSurrogate(value.charCodeAt(start)) && isLowSurrogate(value.charCodeAt(start + 1))) {
        end += 1;
      }
    }
    const encoded = JSON.stringify(value.slice(start, end));
    if (encoded === undefined) throw new Error("canonical JSON string did not serialize");
    writer.write(encoded.slice(1, -1));
    start = end;
  }
  writer.write('"');
}

function assertCanonicalHashUnicode(value: string): void {
  try {
    assertValidUnicode(value);
  } catch (cause: unknown) {
    throw canonicalHashValidationError("JSON string contains an unpaired surrogate", cause);
  }
}

function assertValidUnicode(value: string): void {
  if (!/[\ud800-\udfff]/u.test(value)) return;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (isHighSurrogate(codeUnit)) {
      if (!isLowSurrogate(value.charCodeAt(index + 1))) throw new TypeError("invalid Unicode");
      index += 1;
    } else if (isLowSurrogate(codeUnit)) {
      throw new TypeError("invalid Unicode");
    }
  }
}

function canonicalHashValidationError(message: string, cause?: unknown): TypeError {
  return new TypeError(message, { cause });
}

export function compareUtf16(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function isCanonicalArrayIndex(key: string, length: number): boolean {
  if (!/^(0|[1-9][0-9]*)$/u.test(key)) return false;
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && index < length && String(index) === key;
}

export function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

export function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}
