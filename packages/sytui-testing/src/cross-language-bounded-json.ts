import type { JsonValue } from "@sytui/spec";

const MAX_JSON_NODES = 65_536;
const MAX_JSON_UTF8_BYTES = 4 * 1_048_576;
const MAX_JSON_STRING_BYTES = 1_048_576;
const MAX_U16 = 65_535;
const MAX_U64_DECIMAL = "18446744073709551615";

export function boundedJson(value: unknown): boolean {
  return visitBoundedJson(
    value,
    24,
    {
      nodes: MAX_JSON_NODES,
      utf8Bytes: MAX_JSON_UTF8_BYTES,
    },
    new WeakSet<object>(),
  );
}

function visitBoundedJson(
  value: unknown,
  depth: number,
  budget: { nodes: number; utf8Bytes: number },
  active: WeakSet<object>,
): boolean {
  if (depth < 0 || budget.nodes <= 0) return false;
  budget.nodes -= 1;
  if (value === null || typeof value === "boolean" || typeof value === "number") return true;
  if (typeof value === "string") {
    const bytes = utf8Bytes(value);
    if (bytes > MAX_JSON_STRING_BYTES || bytes > budget.utf8Bytes) return false;
    budget.utf8Bytes -= bytes;
    return true;
  }
  if (Array.isArray(value)) {
    if (value.length > 4_096 || active.has(value)) return false;
    active.add(value);
    try {
      return value.every((entry) => visitBoundedJson(entry, depth - 1, budget, active));
    } finally {
      active.delete(value);
    }
  }
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length > 256 || active.has(value)) return false;
  active.add(value);
  try {
    return keys.every((key) => {
      const keyBytes = utf8Bytes(key);
      if (keyBytes > 256 || keyBytes > budget.utf8Bytes) return false;
      budget.utf8Bytes -= keyBytes;
      return visitBoundedJson(value[key], depth - 1, budget, active);
    });
  } finally {
    active.delete(value);
  }
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonArray(value: unknown): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).toSorted();
  const wanted = [...expected].toSorted();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

export function exactRecord(
  value: unknown,
  keys: readonly string[],
): value is Readonly<Record<string, JsonValue>> {
  return isRecord(value) && hasExactKeys(value, keys);
}

export function isUint64(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(0|[1-9][0-9]{0,19})$/u.test(value) &&
    (value.length < MAX_U64_DECIMAL.length || value <= MAX_U64_DECIMAL)
  );
}

export function isRevision(
  value: unknown,
): value is Readonly<{ readonly major: number; readonly minor: number }> {
  return (
    isRecord(value) &&
    exactRecord(value, ["major", "minor"]) &&
    isNonNegativeInteger(value.major) &&
    value.major <= MAX_U16 &&
    isNonNegativeInteger(value.minor) &&
    value.minor <= MAX_U16
  );
}

export function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
