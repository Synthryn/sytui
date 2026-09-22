import { isDataGridArray } from "./data-grid-boundary.ts";

export const MAX_DATA_GRID_QUERY_COLUMNS = 256;
export const MAX_DATA_GRID_CHILDREN = 65_536;
export const MAX_DATA_GRID_VALUE_DEPTH = 32;
export const MAX_DATA_GRID_PROPS = 256;
export const MAX_DATA_GRID_RESULT_PROPERTIES = 16;
export const MAX_DATA_GRID_ROW_PROPERTIES = 16;

export function withSnapshotObject<Value>(
  value: object,
  seen: WeakSet<object>,
  path: string,
  callback: () => Value,
): Value {
  if (seen.has(value)) throw new TypeError(`${path} contains a cycle`);
  seen.add(value);
  try {
    return callback();
  } finally {
    seen.delete(value);
  }
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUnknownArray(value: unknown): value is readonly unknown[] {
  return isDataGridArray(value);
}

export function isBoundedInteger(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}
