import { boundedGraphemePrefix } from "@sytui/controllers";

export function boundedCount(value: number, maximum: number): number {
  return Number.isSafeInteger(value) ? Math.max(1, Math.min(maximum, value)) : 1;
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

export function finiteNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(3)));
}

export function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const normalized = (value ?? "").replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return boundedGraphemeText(normalized, maximum, fallback);
}

export function boundedGraphemeText(
  value: string | undefined,
  maximum: number,
  fallback: string,
): string {
  const source = value ?? fallback;
  const result = boundedGraphemePrefix(source, maximum);
  return result.length === 0 ? fallback : result;
}
