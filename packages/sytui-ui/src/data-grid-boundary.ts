const SAFE_ARRAY_IS_ARRAY = Array.isArray;
const SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const SAFE_REFLECT_OWN_KEYS = Reflect.ownKeys;

export const MAX_DATA_GRID_PROPERTY_KEY_LENGTH = 256;

export type DataGridPropertyEntry = readonly [string, unknown];

/**
 * Read a bounded own-property snapshot without invoking accessors.  The
 * caller supplies the object-specific limit; an oversized key list is
 * rejected before any descriptor or value is inspected.
 */
export function readBoundedDataGridProperties(
  value: object,
  path: string,
  maximum: number,
): readonly DataGridPropertyEntry[] {
  let keys: readonly PropertyKey[];
  try {
    keys = SAFE_REFLECT_OWN_KEYS(value);
  } catch (cause: unknown) {
    throw unreadableBoundary(path, cause);
  }
  if (keys.length > maximum) {
    throw new RangeError(`${path} exceeds ${maximum} properties`);
  }
  const entries: Array<[string, unknown]> = [];
  for (const key of keys) {
    if (typeof key !== "string") {
      throw new TypeError(`${path} contains a symbol property`);
    }
    if (key.length > MAX_DATA_GRID_PROPERTY_KEY_LENGTH) {
      throw new RangeError(`${path} contains an oversized key`);
    }
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
    } catch (cause: unknown) {
      throw unreadableBoundary(`${path}.${key}`, cause);
    }
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new TypeError(`${path}.${key} must be a data property`);
    }
    entries.push([key, descriptor.value]);
  }
  return entries;
}

export function readDataGridProperty(
  entries: readonly DataGridPropertyEntry[],
  key: string,
): unknown {
  for (const entry of entries) {
    if (entry[0] === key) return entry[1];
  }
  return undefined;
}

export function readBoundedDataGridArrayLength(
  value: unknown,
  path: string,
  maximum: number,
): number {
  if (!isDataGridArray(value)) throw new TypeError(`${path} must be an array`);
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, "length");
  } catch (cause: unknown) {
    throw unreadableBoundary(path, cause);
  }
  const length =
    descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "number"
      ? descriptor.value
      : undefined;
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0
  ) {
    throw new TypeError(`${path}.length must be a safe integer`);
  }
  if (length > maximum) throw new RangeError(`${path} exceeds ${maximum} items`);
  return length;
}

export function readDataGridArrayElement(value: unknown, index: number, path: string): unknown {
  if (!isDataGridArray(value)) throw new TypeError(`${path} must be an array`);
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, String(index));
  } catch (cause: unknown) {
    throw unreadableBoundary(`${path}[${String(index)}]`, cause);
  }
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new TypeError(`${path}[${String(index)}] must be a data property`);
  }
  return descriptor.value;
}

export function isDataGridArray(value: unknown): value is readonly unknown[] {
  try {
    return SAFE_ARRAY_IS_ARRAY(value);
  } catch (cause: unknown) {
    throw unreadableBoundary("DataGrid array", cause);
  }
}

function unreadableBoundary(path: string, cause: unknown): TypeError | RangeError {
  if (cause instanceof RangeError || cause instanceof TypeError) return cause;
  return new TypeError(`${path} contains unreadable data`);
}
