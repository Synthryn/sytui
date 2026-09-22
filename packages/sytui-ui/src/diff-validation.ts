import type { DiffLineKind } from "./diff-model.ts";

export const DEFAULT_DIFF_MAX_LINES = 512;
export const MAX_DIFF_LINES = 8_192;
export const MAX_DIFF_MATERIALIZED = 2_048;
export const MAX_DIFF_SOURCE_LENGTH = 4 * 1024 * 1024;
export const MAX_DIFF_LABEL_LENGTH = 4_096;
export const MAX_DIFF_SEMANTIC_PREVIEW_LENGTH = 4_096;

export function safeLineNumber(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function boundedMaterialized(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_DIFF_MAX_LINES;
  return Math.max(1, Math.min(MAX_DIFF_MATERIALIZED, value));
}

export function boundedOffset(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) return 0;
  return Math.min(value, MAX_DIFF_LINES - 1);
}

export function boundedText(value: string, maximum: number, fallback?: string): string {
  const source = fallback !== undefined && value.trim().length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const result = source.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

export function normalizeKind(value: DiffLineKind | undefined): DiffLineKind {
  return value !== undefined && DIFF_LINE_KINDS.has(value) ? value : "context";
}

const DIFF_LINE_KINDS: ReadonlySet<DiffLineKind> = new Set<DiffLineKind>([
  "added",
  "removed",
  "context",
  "hunk",
  "meta",
]);
