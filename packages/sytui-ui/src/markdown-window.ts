import { graphemeMetrics } from "@sytui/controllers";
import { TextWrapUnavailableError, type TextWrapProvider } from "@sytui/jsx";

import { createRichTextModel, type RichTextRun } from "./rich-text.ts";
import { wrappedRichTextRows } from "./rich-text-wrap.ts";
import { boundedTableCount } from "./composite-window.ts";
import { parseInline, type InlineToken } from "./markdown-inline.ts";
import { tableIsCompact, tablePhysicalRows } from "./table-structure.ts";
import {
  markdownCodeLineStart,
  MAX_CODE_BLOCK_LINES,
  setMarkdownCodeLineStart,
  type MarkdownBlock,
} from "./markdown-parser.ts";

/** Maximum physical rows admitted by one Markdown row-window calculation. */
export const MAX_MARKDOWN_RENDERED_ROWS = 1_000_000;
/** Default number of physical rows returned by a Markdown row window. */
export const DEFAULT_MARKDOWN_RENDERED_ROWS = 24;

export interface MarkdownRenderedRowWindowOptions {
  /** Terminal columns used by inline wrapping. */
  readonly columns?: number;
  /** Alias for `columns` used by width-oriented callers. */
  readonly width?: number;
  /** Number of physical rows in the returned window. */
  readonly rows?: number;
  /** Alias for `rows` used by bounded materialization callers. */
  readonly limit?: number;
  /** Alias for `rows` used by content surfaces. */
  readonly maxRows?: number;
  /** First physical row in the complete rendered document. */
  readonly offsetRow?: number;
  /** Alias for `offsetRow`. */
  readonly offset?: number;
  /** Internal width hint used when Markdown displays themed link URLs. */
  readonly includeLinkUrl?: boolean;
  /**
   * Rust-canonical wrapping from the host (`RenderContext.textWrap`). Row
   * accounting never wraps in TypeScript, so a window without a provider
   * throws `TextWrapUnavailableError`.
   */
  readonly textWrap?: TextWrapProvider;
}

/** Bounded physical row range and continuation evidence for one render. */
export interface MarkdownRenderedRowRange {
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly totalRows: number;
  readonly start: number;
  readonly end: number;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly continuation: Readonly<{
    readonly before: boolean;
    readonly after: boolean;
  }>;
}

export interface MarkdownRenderedBlockRange {
  readonly index: number;
  readonly start: number;
  readonly end: number;
}

export interface MarkdownRenderedBlockSlice {
  readonly block: MarkdownBlock;
  readonly index: number;
  readonly start: number;
  readonly end: number;
  /** Rows to skip inside the sliced block before the requested window. */
  readonly offset: number;
}

export function markdownRenderedRowWindow(
  blocks: readonly MarkdownBlock[],
  options: MarkdownRenderedRowWindowOptions = {},
): MarkdownRenderedRowRange {
  const columns = boundedColumns(options.columns ?? options.width ?? 80);
  const textWrap = requiredTextWrap(options.textWrap);
  const totalRows =
    blocks.length === 0
      ? 1
      : Math.min(
          MAX_MARKDOWN_RENDERED_ROWS,
          markdownRows(blocks, columns, options.includeLinkUrl === true, textWrap),
        );
  const requestedStart = boundedOffset(options.offsetRow ?? options.offset ?? 0);
  const start = Math.min(requestedStart, totalRows);
  const limit = boundedRows(options.rows ?? options.limit ?? options.maxRows);
  const requestedEnd = Math.min(totalRows, start + limit);
  const end = boundedMaterializationEnd(
    blocks,
    columns,
    start,
    requestedEnd,
    options.includeLinkUrl === true,
    textWrap,
  );
  const hasEarlier = start > 0;
  const hasLater = end < totalRows;
  return Object.freeze({
    viewport: Object.freeze({ columns, rows: Math.max(1, end - start) }),
    totalRows,
    start,
    end,
    hasEarlier,
    hasLater,
    continuation: Object.freeze({ before: hasEarlier, after: hasLater }),
  });
}

function boundedMaterializationEnd(
  blocks: readonly MarkdownBlock[],
  columns: number,
  start: number,
  requestedEnd: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): number {
  let end = requestedEnd;
  for (const range of markdownBlockRowRanges(blocks, columns, includeLinkUrl, textWrap)) {
    if (range.end <= start || range.start >= requestedEnd) continue;
    const block = blocks[range.index];
    if (block?.kind !== "table") continue;
    const localStart = Math.max(0, start - range.start);
    const physicalRows = markdownTablePhysicalRows(block, columns);
    if (block.rows.length === 0 || localStart >= physicalRows.total) continue;
    const firstRow = Math.max(
      0,
      Math.floor(Math.max(0, localStart - physicalRows.header) / physicalRows.data),
    );
    const capacity = boundedTableCount(undefined, block.columns.length);
    const cap =
      range.start +
      physicalRows.header +
      Math.min(block.rows.length, firstRow + capacity) * physicalRows.data;
    end = Math.min(end, cap);
  }
  return Math.max(start, end);
}

/** Count rows using the Rust wrap provider that also paints RichTextBlocks. */
export function markdownRows(
  blocks: readonly MarkdownBlock[],
  columns: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): number {
  return markdownBlockRowRanges(blocks, columns, includeLinkUrl, textWrap).at(-1)?.end ?? 0;
}

export function markdownBlockRowRanges(
  blocks: readonly MarkdownBlock[],
  columns: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): readonly MarkdownRenderedBlockRange[] {
  let total = 0;
  const ranges: MarkdownRenderedBlockRange[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block === undefined) continue;
    const start = total;
    total = boundedAdd(
      total,
      markdownBlockRows(block, boundedColumns(columns), includeLinkUrl, textWrap),
    );
    ranges.push(Object.freeze({ index, start, end: total }));
    if (total >= MAX_MARKDOWN_RENDERED_ROWS) break;
  }
  return Object.freeze(ranges);
}

/** Select only blocks and block records intersecting one physical row window. */
export function markdownBlockSlices(
  blocks: readonly MarkdownBlock[],
  columns: number,
  start: number,
  end: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): readonly MarkdownRenderedBlockSlice[] {
  const bounded = boundedColumns(columns);
  const slices: MarkdownRenderedBlockSlice[] = [];
  for (const range of markdownBlockRowRanges(blocks, bounded, includeLinkUrl, textWrap)) {
    if (range.end <= start || range.start >= end) continue;
    const block = blocks[range.index];
    if (block === undefined) continue;
    const localStart = Math.max(0, start - range.start);
    const localEnd = Math.min(range.end - range.start, end - range.start);
    const sliced = sliceBlock(block, bounded, localStart, localEnd, includeLinkUrl, textWrap);
    slices.push(
      Object.freeze({
        block: sliced.block,
        index: range.index,
        start: range.start + sliced.start,
        end: range.start + sliced.end,
        offset: sliced.offset ?? Math.max(0, localStart - sliced.start),
      }),
    );
  }
  return Object.freeze(slices);
}

/** Rows occupied by a block before its trailing layout gap, when one exists. */
export function markdownBlockContentRows(
  block: MarkdownBlock,
  columns: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): number {
  if (block.kind !== "table")
    return markdownBlockRows(block, boundedColumns(columns), includeLinkUrl, textWrap);
  return markdownTablePhysicalRows(block, boundedColumns(columns)).total;
}

interface SlicedBlock {
  readonly block: MarkdownBlock;
  readonly start: number;
  readonly end: number;
  readonly offset?: number;
}

function sliceBlock(
  block: MarkdownBlock,
  columns: number,
  start: number,
  end: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): SlicedBlock {
  if (block.kind === "list") {
    return sliceListBlock(block, columns, start, end, includeLinkUrl, textWrap);
  }
  if (block.kind === "table") return sliceTableBlock(block, columns, start, end);
  if (block.kind === "code") {
    const lines = block.source.split("\n");
    const visibleLength = block.truncated
      ? Math.min(lines.length, Math.max(0, MAX_CODE_BLOCK_LINES - 1))
      : lines.length;
    const lineStart = Math.min(visibleLength, Math.max(0, start));
    const lineEnd = Math.min(visibleLength, Math.max(lineStart, end));
    const source = lines.slice(lineStart, lineEnd).join("\n");
    const isTruncated = block.truncated === true && lineEnd === visibleLength;
    const slicedBlock = Object.freeze({
      kind: "code" as const,
      ...(block.language === undefined ? {} : { language: block.language }),
      source,
      ...(isTruncated ? { truncated: true } : {}),
    });
    setMarkdownCodeLineStart(slicedBlock, markdownCodeLineStart(block) + lineStart);
    return {
      block: slicedBlock,
      start: lineStart,
      end: lineEnd,
    };
  }
  return { block, start: 0, end: markdownBlockRows(block, columns, includeLinkUrl, textWrap) };
}

function sliceListBlock(
  block: Extract<MarkdownBlock, { readonly kind: "list" }>,
  columns: number,
  start: number,
  end: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): SlicedBlock {
  const ranges = listItemRanges(block, columns, includeLinkUrl, textWrap);
  const selected = ranges.filter((range) => range.end > start && range.start < end);
  if (selected.length === 0) return { block, start: 0, end: ranges.at(-1)?.end ?? 0 };
  const first = selected[0];
  const last = selected.at(-1);
  if (last === undefined || first === undefined) return { block, start: 0, end: 0 };
  const items = block.items.slice(first.index, last.index + 1);
  return {
    block: Object.freeze({
      ...block,
      ...(block.start === undefined
        ? { start: first.index + 1 }
        : { start: block.start + first.index }),
      items: Object.freeze(items),
    }),
    start: first.start,
    end: last.end,
  };
}

function sliceTableBlock(
  block: Extract<MarkdownBlock, { readonly kind: "table" }>,
  columns: number,
  start: number,
  end: number,
): SlicedBlock {
  const physicalRows = markdownTablePhysicalRows(block, columns);
  if (block.rows.length === 0) {
    return { block, start: 0, end: physicalRows.total, offset: start };
  }
  const firstRow = Math.min(
    block.rows.length - 1,
    Math.max(0, Math.floor(Math.max(0, start - physicalRows.header) / physicalRows.data)),
  );
  const lastRow = Math.min(
    block.rows.length,
    Math.ceil(
      Math.max(0, Math.min(end, physicalRows.total) - physicalRows.header) / physicalRows.data,
    ),
  );
  const selectedStart = Math.min(firstRow, Math.max(0, lastRow - 1));
  const selectedEnd = Math.max(selectedStart + 1, lastRow);
  const rows = block.rows.slice(selectedStart, selectedEnd);
  const offset =
    start < physicalRows.header
      ? start
      : physicalRows.header +
        Math.max(0, start - (physicalRows.header + selectedStart * physicalRows.data));
  return {
    block: Object.freeze({ ...block, rows: Object.freeze(rows) }),
    start:
      start < physicalRows.header ? 0 : physicalRows.header + selectedStart * physicalRows.data,
    end: physicalRows.header + selectedEnd * physicalRows.data,
    offset,
  };
}

interface ItemRange {
  readonly index: number;
  readonly start: number;
  readonly end: number;
}

function listItemRanges(
  block: Extract<MarkdownBlock, { readonly kind: "list" }>,
  columns: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): readonly ItemRange[] {
  const ranges: ItemRange[] = [];
  let cursor = 0;
  for (let index = 0; index < block.items.length; index += 1) {
    const item = block.items[index];
    if (item === undefined) continue;
    const marker = listMarker(block, index, item.checked);
    const height = wrappedTokenRows(
      parseInline(item.source),
      contentWidth(columns, marker),
      includeLinkUrl,
      textWrap,
    );
    ranges.push(Object.freeze({ index, start: cursor, end: cursor + height }));
    cursor += height;
  }
  return Object.freeze(ranges);
}

function markdownTablePhysicalRows(
  block: Extract<MarkdownBlock, { readonly kind: "table" }>,
  columns: number,
): ReturnType<typeof tablePhysicalRows> {
  return tablePhysicalRows(
    tableIsCompact(columns, block.columns.length),
    block.columns.length,
    block.rows.length,
  );
}

function markdownBlockRows(
  block: MarkdownBlock,
  columns: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): number {
  if (block.kind === "code") {
    const lines = block.source.split("\n");
    const visible = block.truncated
      ? Math.min(lines.length, Math.max(0, MAX_CODE_BLOCK_LINES - 1))
      : Math.min(lines.length, MAX_CODE_BLOCK_LINES);
    return Math.max(1, visible) + (block.truncated === true ? 1 : 0);
  }
  if (block.kind === "thematic" || block.kind === "notice") return 1;
  if (block.kind === "table") return markdownTablePhysicalRows(block, columns).total;
  if (block.kind === "list") {
    let rows = 0;
    for (let itemIndex = 0; itemIndex < block.items.length; itemIndex += 1) {
      const item = block.items[itemIndex];
      if (item === undefined) continue;
      const marker = listMarker(block, itemIndex, item.checked);
      rows = boundedAdd(
        rows,
        wrappedTokenRows(
          parseInline(item.source),
          contentWidth(columns, marker),
          includeLinkUrl,
          textWrap,
        ),
      );
    }
    return Math.max(1, rows);
  }
  if (block.kind === "quote") {
    return (
      wrappedTokenRows(
        parseInline(block.source),
        contentWidth(columns, "│ "),
        includeLinkUrl,
        textWrap,
      ) + countNewlines(block.source)
    );
  }
  return wrappedTokenRows(parseInline(block.source), columns, includeLinkUrl, textWrap);
}

function wrappedTokenRows(
  tokens: readonly InlineToken[],
  columns: number,
  includeLinkUrl: boolean,
  textWrap: TextWrapProvider,
): number {
  const model = createRichTextModel(
    tokens.flatMap((token): readonly RichTextRun[] => {
      if (token.kind === "link") {
        return [
          { text: token.text, kind: "link" as const, href: token.href },
          ...(includeLinkUrl ? [{ text: ` (${token.href})` }] : []),
        ];
      }
      if (token.kind === "emphasis") {
        return [{ text: token.text, kind: "emphasis" as const, strong: token.strong }];
      }
      if (token.kind === "code") return [{ text: token.text, kind: "code" as const }];
      if (token.kind === "strike") return [{ text: token.text }];
      return [{ text: token.text }];
    }),
  );
  return wrappedRichTextRows(model, columns, textWrap);
}

function listMarker(
  block: Extract<MarkdownBlock, { readonly kind: "list" }>,
  itemIndex: number,
  checked: boolean | undefined,
): string {
  const check = checked === undefined ? "" : checked ? "[x] " : "[ ] ";
  const ordinal = (block.start ?? 1) + itemIndex;
  return `${block.ordered ? `${String(ordinal)}. ` : "- "}${check}`;
}

function contentWidth(columns: number, marker: string): number {
  const markerWidth = graphemeMetrics(marker).widths.reduce((total, width) => total + width, 0);
  return Math.max(1, columns - markerWidth);
}

function boundedColumns(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(32_768, value) : 80;
}

function boundedRows(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0) {
    return DEFAULT_MARKDOWN_RENDERED_ROWS;
  }
  return Math.min(MAX_MARKDOWN_RENDERED_ROWS, value);
}

function boundedOffset(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(MAX_MARKDOWN_RENDERED_ROWS, value) : 0;
}

function boundedAdd(left: number, right: number): number {
  return left >= MAX_MARKDOWN_RENDERED_ROWS - right ? MAX_MARKDOWN_RENDERED_ROWS : left + right;
}

function countNewlines(value: string): number {
  let count = 0;
  for (const character of value) if (character === "\n") count += 1;
  return count;
}

function requiredTextWrap(textWrap: TextWrapProvider | undefined): TextWrapProvider {
  if (textWrap === undefined) throw new TextWrapUnavailableError();
  return textWrap;
}
