export const MAX_PUBLIC_RECEIPT_ITEMS = 65_536;
export const MAX_PUBLIC_ARGUMENTS = 1_024;
export const MAX_PUBLIC_STRING_LENGTH = 1_048_576;
export const MAX_PUBLIC_ERROR_ITEMS = 256;
export const MAX_PUBLIC_SEQUENCE_ITEMS = 512;
export const MAX_PUBLIC_PATH_ITEMS = 256;
export const MAX_PUBLIC_MODIFIERS = 4;
export const MAX_PUBLIC_POINTER_COORDINATE = 1_000_000;

export function adaptPublicArray<Value>(
  value: unknown,
  adapt: (value: unknown) => Value,
  label: string,
): readonly Value[] {
  return adaptBoundedArray(value, adapt, label, MAX_PUBLIC_RECEIPT_ITEMS);
}

export function adaptBoundedArray<Value>(
  value: unknown,
  adapt: (value: unknown) => Value,
  label: string,
  maximum: number,
): readonly Value[] {
  const array = readArray(value, label, maximum);
  const output: Value[] = [];
  for (let index = 0; index < array.length; index += 1) {
    output.push(adapt(array[index]));
  }
  return Object.freeze(output);
}

export function nullableAdapt<Value>(
  value: unknown,
  adapt: (value: unknown) => Value,
): Value | null {
  return value === null ? null : adapt(value);
}

export function adaptNodeIdArray(value: unknown, label: string): readonly bigint[] {
  return adaptBoundedArray(
    value,
    (entry) => requiredNodeId(entry, label),
    label,
    MAX_PUBLIC_PATH_ITEMS,
  );
}

export function adaptInputModifiers(value: unknown, label: string) {
  return adaptBoundedArray(
    value,
    (entry) =>
      requiredEnum(entry, ["shift", "alt", "ctrl", "meta", "super", "hyper"] as const, label),
    label,
    MAX_PUBLIC_MODIFIERS + 2,
  );
}

export function adaptCommandModifiers(
  value: unknown,
  label: string,
): readonly ("alt" | "control" | "meta" | "shift")[] {
  const modifiers = readArray(value, label);
  if (modifiers.length > MAX_PUBLIC_MODIFIERS) throw new TypeError(`too many ${label}`);
  const output = adaptBoundedArray(
    modifiers,
    (entry) => requiredEnum(entry, ["alt", "control", "meta", "shift"] as const, label),
    label,
    MAX_PUBLIC_MODIFIERS,
  );
  if (new Set<string>(output).size !== output.length) throw new TypeError(`duplicate ${label}`);
  return output;
}

export function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value) || Array.isArray(value)) throw new TypeError(`invalid ${label}`);
  return value;
}

export function readArray(
  value: unknown,
  label: string,
  maximum = MAX_PUBLIC_RECEIPT_ITEMS,
): readonly unknown[] {
  if (!Array.isArray(value) || value.length > maximum) throw new TypeError(`invalid ${label}`);
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw new TypeError(`invalid ${label}`);
  }
  return value;
}

export function requiredField(record: Record<string, unknown>, key: string): unknown {
  if (!Object.hasOwn(record, key)) throw new TypeError(`missing receipt field ${key}`);
  return record[key];
}

export function optionalField(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > MAX_PUBLIC_STRING_LENGTH)
    throw new TypeError(`invalid ${label}`);
  return value;
}

export function nullableString(value: unknown, label: string): string | null {
  return value === null ? null : requiredString(value, label);
}

export function requiredBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`invalid ${label}`);
  return value;
}

export function requiredEnum<Value extends string | number | null>(
  value: unknown,
  allowed: readonly Value[],
  label: string,
): Value {
  if (!isAllowed(value, allowed)) throw new TypeError(`invalid ${label}`);
  return value;
}

export function isAllowed<Value extends string | number | null>(
  value: unknown,
  allowed: readonly Value[],
): value is Value {
  return allowed.some((candidate) => candidate === value);
}

export function requiredNodeId(value: unknown, label: string): bigint {
  if (typeof value !== "bigint" || value < 0n) throw new TypeError(`invalid ${label}`);
  return value;
}

export function nullableNodeId(value: unknown, label: string): bigint | null {
  return value === null ? null : requiredNodeId(value, label);
}

export function safeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new TypeError(`invalid ${label}`);
  return value;
}

export function nonNegativeInteger(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (integer < 0) throw new TypeError(`invalid ${label}`);
  return integer;
}

export function positiveInteger(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (integer < 1) throw new TypeError(`invalid ${label}`);
  return integer;
}

export function pointerCoordinate(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (integer < 0 || integer > MAX_PUBLIC_POINTER_COORDINATE)
    throw new TypeError(`invalid ${label}`);
  return integer;
}

export function pointerDelta(value: unknown, label: string): number {
  const integer = safeInteger(value, label);
  if (Math.abs(integer) > MAX_PUBLIC_POINTER_COORDINATE) throw new TypeError(`invalid ${label}`);
  return integer;
}

export function nullableTimestamp(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new TypeError(`invalid ${label}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
