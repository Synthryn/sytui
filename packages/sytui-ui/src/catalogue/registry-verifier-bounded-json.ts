import {
  MAX_SNAPSHOT_ARRAY_LENGTH,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_NODES,
  MAX_SNAPSHOT_STRINGS,
  UTF8_ENCODER,
  type SnapshotBudget,
  type SnapshotJsonObject,
  type SnapshotJsonValue,
} from "./registry-verifier-types.ts";

export function createSnapshotBudget(): SnapshotBudget {
  return { seen: new WeakSet<object>(), nodes: 0, strings: 0, bytes: 0 };
}

export function hasManifestShape(value: unknown, expected: readonly string[]): boolean {
  if (!isPlainObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== expected.length) return false;
  const allowed = new Set(expected);
  return keys.every((key) => typeof key === "string" && allowed.has(key));
}

export function readExactRecord(
  value: unknown,
  expected: readonly string[],
  budget: SnapshotBudget,
): Readonly<Record<string, unknown>> | undefined {
  if (!isPlainObject(value) || !enterNode(value, budget)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== expected.length) return undefined;
  const allowed = new Set(expected);
  const record: Record<string, unknown> = {};
  Object.setPrototypeOf(record, null);
  for (const key of keys) {
    if (typeof key !== "string" || !allowed.has(key)) return undefined;
    const descriptor = readOwnDataDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !samePropertyValue(value, key, descriptor.value)
    ) {
      return undefined;
    }
    if (!consumeString(key, budget)) return undefined;
    record[key] = descriptor.value;
  }
  return record;
}

export function readArray(value: unknown, budget: SnapshotBudget): readonly unknown[] | undefined {
  if (!Array.isArray(value) || !isPlainArray(value) || !enterNode(value, budget)) return undefined;
  const lengthDescriptor = readOwnDataDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    lengthDescriptor.enumerable ||
    lengthDescriptor.configurable ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_SNAPSHOT_ARRAY_LENGTH ||
    !samePropertyValue(value, "length", lengthDescriptor.value)
  ) {
    return undefined;
  }
  const length = lengthDescriptor.value;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1 || !consumeString("length", budget)) return undefined;
  const entries: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const key = String(index);
    const descriptor = readOwnDataDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !samePropertyValue(value, key, descriptor.value)
    ) {
      return undefined;
    }
    if (!consumeString(key, budget)) return undefined;
    entries.push(descriptor.value);
  }
  for (const key of keys) {
    if (key === "length") continue;
    if (typeof key !== "string" || !isArrayIndexKey(key, length)) return undefined;
  }
  return entries;
}

export function readStringArray(
  value: unknown,
  budget: SnapshotBudget,
  allowEmpty: boolean,
): readonly string[] | undefined {
  const values = readArray(value, budget);
  if (values === undefined || (!allowEmpty && values.length === 0)) return undefined;
  const strings: string[] = [];
  for (const entry of values) {
    const string = readString(entry, budget, false);
    if (string === undefined) return undefined;
    strings.push(string);
  }
  return safeArray(strings);
}

export function readJsonRecord(
  value: unknown,
  budget: SnapshotBudget,
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = readAnyRecord(value, budget);
  return record;
}

export function readJsonValue(
  value: unknown,
  budget: SnapshotBudget,
  depth: number,
): SnapshotJsonValue | undefined {
  if (depth > 8) return undefined;
  if (value === null) return addBytes(budget, 4) ? null : undefined;
  if (typeof value === "string") return consumeString(value, budget) ? value : undefined;
  if (typeof value === "boolean") return addBytes(budget, value ? 4 : 5) ? value : undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    const encoded = JSON.stringify(value);
    return encoded !== undefined && addBytes(budget, UTF8_ENCODER.encode(encoded).byteLength)
      ? value
      : undefined;
  }
  if (Array.isArray(value)) {
    const values = readArray(value, budget);
    if (values === undefined) return undefined;
    const nested: SnapshotJsonValue[] = [];
    for (const entry of values) {
      const item = readJsonValue(entry, budget, depth + 1);
      if (item === undefined) return undefined;
      nested.push(item);
    }
    return canonicalArray(nested);
  }
  if (typeof value !== "object") return undefined;
  return readAnyRecord(value, budget, depth);
}

export function readString(
  value: unknown,
  budget: SnapshotBudget,
  allowEmpty: boolean,
): string | undefined {
  return typeof value === "string" &&
    (allowEmpty || value.length > 0) &&
    consumeString(value, budget)
    ? value
    : undefined;
}

export function readNullableString(
  value: unknown,
  budget: SnapshotBudget,
): string | null | undefined {
  if (value === null) return addBytes(budget, 4) ? null : undefined;
  return readString(value, budget, true);
}

export function safeArray<T>(values: readonly T[]): T[] {
  return [...values];
}

export function canonicalArray<T>(values: readonly T[]): T[] {
  const result = [...values];
  Object.setPrototypeOf(result, null);
  return result;
}

export function safeObject(
  entries: readonly (readonly [string, unknown])[],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  Object.setPrototypeOf(result, null);
  for (const [key, value] of entries) {
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  }
  return result;
}

export function safeJsonObject(
  entries: readonly (readonly [string, SnapshotJsonValue])[],
): SnapshotJsonObject {
  const result: SnapshotJsonObject = {};
  Object.setPrototypeOf(result, null);
  for (const [key, value] of entries) {
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  }
  return result;
}

function readAnyRecord(
  value: object,
  budget: SnapshotBudget,
  depth = 0,
): Readonly<Record<string, SnapshotJsonValue>> | undefined {
  if (!isPlainObject(value) || !enterNode(value, budget)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length > MAX_SNAPSHOT_ARRAY_LENGTH) return undefined;
  const entries: [string, SnapshotJsonValue][] = [];
  for (const key of keys) {
    if (typeof key !== "string") return undefined;
    const descriptor = readOwnDataDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !samePropertyValue(value, key, descriptor.value)
    ) {
      return undefined;
    }
    if (!consumeString(key, budget)) return undefined;
    const nested = readJsonValue(descriptor.value, budget, depth + 1);
    if (nested === undefined) return undefined;
    entries.push([key, nested]);
  }
  return safeJsonObject(entries);
}

function consumeString(value: string, budget: SnapshotBudget): boolean {
  if (budget.strings >= MAX_SNAPSHOT_STRINGS || value.length > MAX_SNAPSHOT_BYTES) return false;
  const bytes = UTF8_ENCODER.encode(value).byteLength;
  if (!addBytes(budget, bytes)) return false;
  budget.strings += 1;
  return true;
}

export function addBytes(budget: SnapshotBudget, bytes: number): boolean {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || budget.bytes > MAX_SNAPSHOT_BYTES - bytes) {
    return false;
  }
  budget.bytes += bytes;
  return true;
}

function enterNode(value: object, budget: SnapshotBudget): boolean {
  if (budget.nodes >= MAX_SNAPSHOT_NODES || budget.seen.has(value)) return false;
  budget.seen.add(value);
  budget.nodes += 1;
  return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Object.prototype;
}

function isPlainArray(value: readonly unknown[]): boolean {
  return Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Array.prototype;
}

interface OwnDataDescriptor {
  readonly configurable: boolean;
  readonly enumerable: boolean;
  readonly value: unknown;
}

function readOwnDataDescriptor(value: object, key: string): OwnDataDescriptor | undefined {
  const descriptor: unknown = Object.getOwnPropertyDescriptor(value, key);
  if (!isRecord(descriptor) || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
    return undefined;
  }
  const configurable = descriptor.configurable;
  const enumerable = descriptor.enumerable;
  if (typeof configurable !== "boolean" || typeof enumerable !== "boolean") return undefined;
  return { configurable, enumerable, value: descriptor.value };
}

function samePropertyValue(value: object, key: string, expected: unknown): boolean {
  return Object.is(Reflect.get(value, key), expected);
}

function isArrayIndexKey(value: string, length: number): boolean {
  const index = Number(value);
  return Number.isSafeInteger(index) && index >= 0 && index < length && String(index) === value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
