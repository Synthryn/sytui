import {
  TEXT_WRAP_MAX_COLUMNS,
  TEXT_WRAP_MAX_WINDOW_ROWS,
  type TextWrapProvider,
} from "@sytui/jsx";

import {
  createRichTextModel,
  type RichTextModel,
  type RichTextModelSpan,
  type RichTextRun,
} from "./rich-text.ts";

/** Half-open physical-row range `[start, end)` inside one wrapped text. */
export interface RichTextRowWindow {
  readonly start: number;
  readonly end: number;
}

/** The physical rows of one wrapped inline model; `rows` holds only the requested window. */
export interface WrappedRichText {
  /** Physical rows in the complete wrapped text (at least one). */
  readonly totalRows: number;
  /** Index of `rows[0]` in the complete wrapped text. */
  readonly firstRow: number;
  readonly rows: readonly RichTextModel[];
}

/**
 * Bound a requested width to the native wrap contract. Wrapping, word breaks
 * and cell widths belong to the Rust engine behind `provider`; this module only
 * projects its original-source row ranges back onto styled spans.
 */
export function wrapColumns(width: number): number {
  return Math.max(
    1,
    Math.min(TEXT_WRAP_MAX_COLUMNS, Number.isFinite(width) ? Math.floor(width) : 1),
  );
}

/** Count the physical rows of an inline model; empty text still occupies one row. */
export function wrappedRichTextRows(
  model: RichTextModel,
  width: number,
  provider: TextWrapProvider,
): number {
  if (model.text.length === 0) return 1;
  return Math.max(1, provider.rowCount({ text: model.text, columns: wrapColumns(width) }));
}

/**
 * Wrap an inline model into styled physical rows. Without `window` every row is
 * materialized (paged through the bounded native window); with one, only the
 * rows inside it cross from Rust and are built in JavaScript.
 */
export function wrapRichText(
  model: RichTextModel,
  width: number,
  provider: TextWrapProvider,
  window?: RichTextRowWindow,
): WrappedRichText {
  if (model.text.length === 0) return Object.freeze({ totalRows: 1, firstRow: 0, rows: [model] });
  const columns = wrapColumns(width);
  const request = { text: model.text, columns };
  const first = window === undefined ? 0 : Math.max(0, Math.floor(window.start));
  const requestedEnd = window === undefined ? Infinity : Math.floor(window.end);
  const rows: RichTextModel[] = [];
  let totalRows = 0;
  let cursor = first;
  for (;;) {
    const remaining = requestedEnd - cursor;
    if (remaining <= 0 && totalRows > 0) break;
    const page = provider.window({
      ...request,
      firstRow: cursor,
      rowLimit: Math.max(1, Math.min(TEXT_WRAP_MAX_WINDOW_ROWS, remaining)),
    });
    totalRows = page.totalRows;
    for (const row of page.rows) rows.push(sliceModel(model, row.sourceStart, row.sourceEnd));
    cursor += page.rows.length;
    if (page.rows.length === 0 || cursor >= totalRows) break;
  }
  return Object.freeze({
    totalRows,
    firstRow: Math.min(first, totalRows),
    rows: Object.freeze(rows),
  });
}

function sliceModel(model: RichTextModel, start: number, end: number): RichTextModel {
  const runs: RichTextRun[] = [];
  let offset = 0;
  for (const span of model.spans) {
    const spanEnd = offset + span.text.length;
    const from = Math.max(start, offset);
    const to = Math.min(end, spanEnd);
    if (from < to) {
      runs.push(
        splitSpan(span, from - offset, to - offset, span.text.slice(from - offset, to - offset)),
      );
    }
    offset = spanEnd;
    if (offset >= end) break;
  }
  return createRichTextModel(runs);
}

function splitSpan(span: RichTextModelSpan, start: number, end: number, text: string): RichTextRun {
  const sourceLength = span.sourceEnd - span.sourceStart;
  const range =
    sourceLength === span.text.length
      ? { start: span.sourceStart + start, end: span.sourceStart + end }
      : { start: span.sourceStart, end: span.sourceEnd };
  const copyText =
    span.copyText.length === span.text.length
      ? span.copyText.slice(start, end)
      : start === 0
        ? span.copyText
        : "";
  return {
    ...span,
    text,
    sourceRange: range,
    sourceStart: undefined,
    sourceEnd: undefined,
    copyText,
  };
}
