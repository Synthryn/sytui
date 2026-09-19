import { graphemeMetrics } from "@sytui/controllers";

import { createRichTextModel } from "./rich-text.ts";
import { wrapRichTextModel } from "./rich-text-block-model.ts";
import { parseInline, type InlineToken } from "./markdown-inline.ts";
import { MAX_CODE_BLOCK_LINES, type MarkdownBlock } from "./markdown-parser.ts";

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
}

/** Bounded physical row range and continuation evidence for one render. */
export interface MarkdownRenderedRowRange {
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

export function markdownRenderedRowWindow(
  blocks: readonly MarkdownBlock[],
  options: MarkdownRenderedRowWindowOptions = {},
): MarkdownRenderedRowRange {
  const columns = boundedColumns(options.columns ?? options.width ?? 80);
  const totalRows =
    blocks.length === 0 ? 1 : Math.min(MAX_MARKDOWN_RENDERED_ROWS, markdownRows(blocks, columns));
  const requestedStart = boundedOffset(options.offsetRow ?? options.offset ?? 0);
  const start = Math.min(requestedStart, totalRows);
  const limit = boundedRows(options.rows ?? options.limit ?? options.maxRows);
  const end = Math.min(totalRows, start + limit);
  const hasEarlier = start > 0;
  const hasLater = end < totalRows;
  return Object.freeze({
    totalRows,
    start,
    end,
    hasEarlier,
    hasLater,
    continuation: Object.freeze({ before: hasEarlier, after: hasLater }),
  });
}

/** Count rows using the same grapheme wrapping model as RichTextBlocks. */
export function markdownRows(blocks: readonly MarkdownBlock[], columns: number): number {
  return markdownBlockRowRanges(blocks, columns).at(-1)?.end ?? 0;
}

export function markdownBlockRowRanges(
  blocks: readonly MarkdownBlock[],
  columns: number,
): readonly MarkdownRenderedBlockRange[] {
  let total = 0;
  const ranges: MarkdownRenderedBlockRange[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block === undefined) continue;
    const start = total;
    total = boundedAdd(total, markdownBlockRows(block, boundedColumns(columns), index));
    ranges.push(Object.freeze({ index, start, end: total }));
    if (total >= MAX_MARKDOWN_RENDERED_ROWS) break;
  }
  return Object.freeze(ranges);
}

function markdownBlockRows(block: MarkdownBlock, columns: number, blockIndex: number): number {
  if (block.kind === "code") {
    const lines = block.source.split("\n");
    const visible = block.truncated
      ? Math.min(lines.length, Math.max(0, MAX_CODE_BLOCK_LINES - 1))
      : Math.min(lines.length, MAX_CODE_BLOCK_LINES);
    return Math.max(1, visible) + (block.truncated === true ? 1 : 0);
  }
  if (block.kind === "thematic" || block.kind === "notice") return 1;
  if (block.kind === "table") {
    const stacked = columns < 40;
    return Math.max(1, (1 + block.rows.length) * (stacked ? block.columns.length : 1));
  }
  if (block.kind === "list") {
    let rows = 0;
    for (let itemIndex = 0; itemIndex < block.items.length; itemIndex += 1) {
      const item = block.items[itemIndex];
      if (item === undefined) continue;
      const marker = listMarker(block, itemIndex, item.checked);
      rows = boundedAdd(
        rows,
        wrappedTokenRows(parseInline(item.source), contentWidth(columns, marker)),
      );
    }
    return Math.max(1, rows);
  }
  if (block.kind === "quote") {
    return (
      wrappedTokenRows(parseInline(block.source), contentWidth(columns, "│ ")) +
      countNewlines(block.source)
    );
  }
  return wrappedTokenRows(parseInline(block.source), columns);
}

function wrappedTokenRows(tokens: readonly InlineToken[], columns: number): number {
  const model = createRichTextModel(
    tokens.map((token) => {
      if (token.kind === "link") {
        return { text: token.text, kind: "link" as const, href: token.href };
      }
      if (token.kind === "emphasis") {
        return { text: token.text, kind: "emphasis" as const, strong: token.strong };
      }
      if (token.kind === "code") return { text: token.text, kind: "code" as const };
      if (token.kind === "strike") return { text: token.text };
      return { text: token.text };
    }),
  );
  return Math.max(1, wrapRichTextModel(model, columns).length);
}

function listMarker(
  block: Extract<MarkdownBlock, { readonly kind: "list" }>,
  itemIndex: number,
  checked: boolean | undefined,
): string {
  const check = checked === undefined ? "" : checked ? "[x] " : "[ ] ";
  return `${block.ordered ? `${String(itemIndex + 1)}. ` : "- "}${check}`;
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
