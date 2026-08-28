import type { UIPropValue } from "./types.ts";

export function recordValue(
  value: UIPropValue | undefined,
): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isRecord(value) ? value : null;
}

export function isRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function arrayValue(value: UIPropValue | undefined): readonly UIPropValue[] | null {
  return Array.isArray(value) ? value : null;
}

export function stringValue(value: UIPropValue | undefined): string | null {
  return typeof value === "string" ? value : null;
}

export function booleanValue(value: UIPropValue | undefined): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function nonNegativeInteger(value: UIPropValue | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
