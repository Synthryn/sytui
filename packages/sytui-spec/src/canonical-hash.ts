import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";

const CANONICAL_HASH_CHUNK_SIZE = 8_192;
const MAX_JSON_DEPTH = 512;
const MAX_JSON_CONTAINER_ENTRIES = 1_048_576;
const MAX_JSON_TRAVERSAL_NODES = 1_048_576;
const MAX_CANONICAL_STRING_CACHE_ENTRIES = 256;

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
    if (this.#buffer.length + value.length > CANONICAL_HASH_CHUNK_SIZE) this.#flush();
    if (value.length > CANONICAL_HASH_CHUNK_SIZE) {
      this.#hash.update(value, "utf8");
      return;
    }
    this.#buffer += value;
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

function writeCanonicalObject(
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
  if (sorted && values.every(isCanonicalPrimitive)) {
    writer.write("{");
    for (let index = 0; index < sortedKeys.length; index += 1) {
      if (index > 0) writer.write(",");
      const key = sortedKeys[index];
      if (key === undefined) throw new Error("canonical JSON key missing");
      const encoded = canonicalPrimitive(values[index]);
      if (encoded === undefined) throw new Error("canonical JSON primitive is missing");
      writer.write(`${JSON.stringify(key)}:${encoded}`);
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

function canonicalPrimitive(value: unknown): string | undefined {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw canonicalHashValidationError("JSON number is not canonical");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    assertCanonicalHashUnicode(value);
    return JSON.stringify(value);
  }
  return undefined;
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
  } catch {
    throw canonicalHashValidationError("JSON string contains an unpaired surrogate");
  }
}

function assertValidUnicode(value: string): void {
  if (value.indexOf("\ud800") === -1 && value.indexOf("\udc00") === -1) return;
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

function canonicalHashValidationError(message: string): TypeError {
  return new TypeError(message);
}

function compareUtf16(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  if (!/^(0|[1-9][0-9]*)$/u.test(key)) return false;
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && index < length && String(index) === key;
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}
