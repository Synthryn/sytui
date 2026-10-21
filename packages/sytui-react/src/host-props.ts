import type { UIPropValue } from "@sytui/jsx";

export const MAX_CHILDREN = 65_536;
export const MAX_DEPTH = 32;
export const MAX_PROPS = 256;
export const MAX_STRING_LENGTH = 1_048_576;

export class ReactHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReactHostError";
  }
}

export function equalPropValue(
  left: UIPropValue | undefined,
  right: UIPropValue | undefined,
): boolean {
  if (left === right) return true;
  if (isPropArray(left) && isPropArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => equalPropValue(value, right[index]))
    );
  }
  if (!isPropObject(left) || !isPropObject(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && equalPropValue(left[key], right[key]))
  );
}

export function clonePropValue(value: unknown, depth: number): UIPropValue {
  if (value === null || typeof value === "boolean" || typeof value === "bigint") return value;
  if (typeof value === "string") {
    validateText(value);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ReactHostError("numeric properties must be finite");
    return value;
  }
  if (depth >= MAX_DEPTH || typeof value !== "object") {
    throw new ReactHostError("property is not a bounded terminal value");
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CHILDREN) throw new ReactHostError("array property exceeds the limit");
    return Object.freeze(value.map((item) => clonePropValue(item, depth + 1)));
  }
  let prototype: object | null;
  try {
    prototype = Reflect.getPrototypeOf(value);
  } catch {
    throw new ReactHostError("property prototype could not be inspected");
  }
  if (prototype !== Object.prototype && prototype !== null) {
    throw new ReactHostError("property objects must use a plain prototype");
  }
  const entries = readEntries(value, "object properties");
  if (entries.length > MAX_PROPS) throw new ReactHostError("object property exceeds the limit");
  const result: Record<string, UIPropValue> = Object.create(null) as Record<string, UIPropValue>;
  for (const [key, item] of entries) {
    if (key.length > MAX_STRING_LENGTH) {
      throw new ReactHostError("nested property name exceeds the limit");
    }
    result[key] = clonePropValue(item, depth + 1);
  }
  return Object.freeze(result);
}

export function readEntries(value: object, label: string): [string, unknown][] {
  try {
    return Object.entries(value);
  } catch {
    throw new ReactHostError(`${label} could not be read`);
  }
}

export function validateText(value: string): void {
  if (value.length > MAX_STRING_LENGTH) throw new ReactHostError("text exceeds the adapter limit");
}

export function isPropObject(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPropArray(value: UIPropValue | undefined): value is readonly UIPropValue[] {
  return Array.isArray(value);
}
