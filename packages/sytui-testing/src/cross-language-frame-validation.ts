import type { JsonValue } from "@sytui/spec";

const MAX_U64_DECIMAL = "18446744073709551615";
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export function validateNativeFrameShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["columns", "cursor", "rows", "spans"]) ||
    !isBoundedInteger(value.columns, 1, 32_768) ||
    !isBoundedInteger(value.rows, 1, 32_768) ||
    !Array.isArray(value.spans) ||
    value.spans.length > Math.min(value.columns * value.rows, 4_096)
  ) {
    return "native cell frame artifact is malformed";
  }
  const spanIds = new Set<string>();
  for (const span of value.spans) {
    if (
      !isRecord(span) ||
      !hasExactKeys(span, [
        "column",
        "id",
        "row",
        "sourceEnd",
        "sourceNode",
        "sourceStart",
        "text",
        "width",
      ]) ||
      !isUint64(span.id) ||
      spanIds.has(span.id) ||
      (span.sourceNode !== null && !isUint64(span.sourceNode)) ||
      !isBoundedInteger(span.column, 0, value.columns - 1) ||
      !isBoundedInteger(span.row, 0, value.rows - 1) ||
      !isBoundedInteger(span.width, 1, value.columns - span.column) ||
      typeof span.text !== "string" ||
      span.text.length === 0 ||
      new TextEncoder().encode(span.text).byteLength > 1_000_000 ||
      !validSourceRange(span.sourceStart, span.sourceEnd)
    ) {
      return "native cell frame span is malformed";
    }
    spanIds.add(span.id);
  }
  const cursor = value.cursor;
  if (
    cursor !== null &&
    (!isRecord(cursor) ||
      !hasExactKeys(cursor, ["column", "row", "shape", "visible"]) ||
      !isBoundedInteger(cursor.column, 0, value.columns - 1) ||
      !isBoundedInteger(cursor.row, 0, value.rows - 1) ||
      (cursor.shape !== "bar" && cursor.shape !== "block" && cursor.shape !== "underline") ||
      typeof cursor.visible !== "boolean")
  ) {
    return "native cell frame cursor is malformed";
  }
  return null;
}

function validSourceRange(start: JsonValue, end: JsonValue): boolean {
  if (start === null || end === null) return start === null && end === null;
  return isBoundedInteger(start, 0, 65_536) && isBoundedInteger(end, 1, 65_536) && start < end;
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function isUint64(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(0|[1-9][0-9]{0,19})$/u.test(value) &&
    (value.length < MAX_U64_DECIMAL.length || value <= MAX_U64_DECIMAL)
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, JsonValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).toSorted(compareText);
  const wanted = [...expected].toSorted(compareText);
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}
