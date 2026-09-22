import type { LogViewerStatus } from "./log-viewer.ts";

export const DEFAULT_LOG_VIEWER_MATERIALIZED = 128;
export const MAX_LOG_VIEWER_ENTRIES = 8_192;
export const MAX_LOG_VIEWER_MATERIALIZED = 2_048;
export const MAX_LOG_VIEWER_LINE_LENGTH = 16_384;
export const MAX_LOG_VIEWER_LABEL_LENGTH = 4_096;
export const MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH = 4_096;
export const MAX_LOG_VIEWER_SEARCH_LENGTH = 512;
export const LOG_VIEWER_TRUNCATION_MARKER = "log: older entries omitted";
export const LOG_VIEWER_CONTENT_TRUNCATION_MARKER = "log: entry content truncated";
export const LOG_VIEWER_SEARCH_TRUNCATION_MARKER = "log: search query truncated";
/** Keep a log scene within the same admission bound as VirtualizedList rows. */
const MAX_RENDERED_LOG_LINES = 512;

export function resolveStatus(status: LogViewerStatus | undefined): LogViewerStatus {
  return status ?? "ready";
}

export function isLogUnavailable(
  lineCount: number,
  status: LogViewerStatus,
  styleDisabled: boolean,
): boolean {
  return lineCount === 0 || status !== "ready" || styleDisabled;
}

function boundedCount(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_LOG_VIEWER_MATERIALIZED;
  return Math.max(1, Math.min(MAX_LOG_VIEWER_MATERIALIZED, value));
}

export function boundedRenderCount(value: number): number {
  return Math.min(MAX_RENDERED_LOG_LINES, boundedCount(value));
}

export function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value ?? fallback;
  if (source.length <= maximum) return source;
  const bounded = source.slice(0, maximum);
  return isLeadingSurrogate(bounded.charCodeAt(bounded.length - 1))
    ? bounded.slice(0, -1)
    : bounded;
}

function isLeadingSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
