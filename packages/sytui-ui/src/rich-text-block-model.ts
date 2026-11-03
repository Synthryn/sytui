import { graphemeMetrics } from "@sytui/controllers";
import type { StyleClassName, UICommonProps, UIKey, UIStyle } from "@sytui/jsx";
import type { UIPartStyles } from "./component-types.ts";
import {
  copyRichText,
  createRichTextModel,
  MAX_RICH_TEXT_LENGTH,
  MAX_RICH_TEXT_RUNS,
  type RichTextModel,
  type RichTextModelSpan,
  type RichTextRun,
  type RichTextSearchOptions,
  type RichTextSourceRange,
  type RichTextSpan,
} from "./rich-text.ts";

/** Maximum block nodes admitted by one structured rich-text surface. */
export const MAX_RICH_TEXT_BLOCKS = 4_096;
/** Maximum recursive list/quote depth admitted by one block surface. */
export const MAX_RICH_TEXT_BLOCK_DEPTH = 64;
/** Maximum list items admitted by one list block. */
export const MAX_RICH_TEXT_BLOCK_ITEMS = 4_096;
/** Maximum authored spacing between block flow children. */
export const MAX_RICH_TEXT_BLOCK_GAP = 256;

export type RichTextBlockKind = "paragraph" | "list" | "quote";

interface RichTextBlockBase {
  readonly kind?: RichTextBlockKind;
  readonly type?: RichTextBlockKind;
  readonly text?: string;
  readonly runs?: readonly RichTextRun[];
  readonly spans?: readonly RichTextSpan[];
  readonly content?: readonly RichTextRun[];
  readonly blocks?: readonly RichTextBlock[];
  readonly children?: readonly RichTextBlock[];
  readonly items?: readonly RichTextListItem[];
  readonly ordered?: boolean;
  readonly start?: number;
  readonly gap?: number;
  readonly marker?: string;
  readonly label?: string;
  readonly className?: StyleClassName;
  readonly style?: UIStyle;
  readonly sourceRange?: RichTextSourceRange;
  readonly sourceStart?: number;
  readonly sourceEnd?: number;
  readonly id?: UIKey;
}

export type RichTextBlock = RichTextBlockBase;

export interface RichTextParagraphBlock extends RichTextBlock {
  readonly kind: "paragraph";
}

export interface RichTextListItem {
  readonly kind?: "item";
  readonly text?: string;
  readonly runs?: readonly RichTextRun[];
  readonly spans?: readonly RichTextSpan[];
  readonly content?: readonly RichTextRun[];
  readonly blocks?: readonly RichTextBlock[];
  readonly children?: readonly RichTextBlock[];
  readonly marker?: string;
  readonly checked?: boolean;
  readonly label?: string;
  readonly className?: StyleClassName;
  readonly style?: UIStyle;
  readonly sourceRange?: RichTextSourceRange;
  readonly sourceStart?: number;
  readonly sourceEnd?: number;
  readonly id?: UIKey;
}

export interface RichTextListBlock extends RichTextBlock {
  readonly kind: "list";
  readonly items: readonly RichTextListItem[];
}

export interface RichTextQuoteBlock extends RichTextBlock {
  readonly kind: "quote";
}

export type RichTextBlockPartStyles = UIPartStyles<
  "root" | "paragraph" | "list" | "item" | "marker" | "quote"
>;

export interface RichTextBlocksProps extends UICommonProps {
  readonly blocks: readonly RichTextBlock[];
  readonly label?: string;
  readonly selectable?: boolean;
  readonly selection?: RichTextSourceRange;
  readonly search?: string | RichTextSearchOptions;
  readonly columns?: number;
  readonly gap?: number;
  readonly wrap?: boolean;
  readonly noColor?: boolean;
  readonly partStyles?: RichTextBlockPartStyles;
}

export interface RichTextBlockModelNode {
  readonly kind: RichTextBlockKind;
  readonly model: RichTextModel;
  readonly blocks: readonly RichTextBlockModelNode[];
  readonly items: readonly RichTextBlockModelItem[];
  readonly marker?: string;
  readonly ordered?: boolean;
  readonly start?: number;
  readonly gap?: number;
  readonly label?: string;
  readonly className?: string;
  readonly style?: UIStyle;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

export interface RichTextBlockModelItem {
  readonly model: RichTextModel;
  readonly blocks: readonly RichTextBlockModelNode[];
  readonly marker?: string;
  readonly checked?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly style?: UIStyle;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

export interface RichTextBlocksModel {
  readonly blocks: readonly RichTextBlockModelNode[];
  readonly spans: readonly RichTextModelSpan[];
  readonly text: string;
  readonly copyText: string;
  readonly searchableText: string;
  readonly sourceLength: number;
}

interface NormalizationState {
  nextSource: number;
  textLength: number;
  nodes: number;
}

/** Normalize a structured block tree once so rendering and copy share ranges. */
export function createRichTextBlocksModel(blocks: readonly RichTextBlock[]): RichTextBlocksModel {
  if (!Array.isArray(blocks)) throw new TypeError("RichText blocks must be an array");
  const state: NormalizationState = { nextSource: 0, textLength: 0, nodes: 0 };
  const normalized = normalizeBlockList(blocks, state, 0);
  const spans = Object.freeze(normalized.flatMap((block) => blockSpans(block)));
  return Object.freeze({
    blocks: normalized,
    spans,
    text: boundedText(normalized.map(blockText).join("\n")),
    copyText: boundedText(normalized.map(blockCopyText).join("\n")),
    searchableText: boundedText(normalized.map(blockSearchableText).join("\n")),
    sourceLength: state.nextSource,
  });
}

/** Copy structured rich text without adding visual list or quote markers. */
export function copyRichTextBlocks(
  model: RichTextBlocksModel,
  selection?: RichTextSourceRange,
): string {
  if (selection === undefined) return model.copyText;
  if (selection.start === 0 && selection.end === model.sourceLength) return model.copyText;
  return copyRichText(model, selection);
}

export function blockText(block: RichTextBlockModelNode): string {
  if (block.kind === "list") return block.items.map(itemText).join("\n");
  return [block.model.text, ...block.blocks.map(blockText)]
    .filter((value) => value.length > 0)
    .join("\n");
}

export function itemText(item: RichTextBlockModelItem): string {
  return [item.model.text, ...item.blocks.map(blockText)]
    .filter((value) => value.length > 0)
    .join("\n");
}

export function blockCopyText(block: RichTextBlockModelNode): string {
  if (block.kind === "list") return block.items.map(itemCopyText).join("\n");
  return [block.model.copyText, ...block.blocks.map(blockCopyText)]
    .filter((value) => value.length > 0)
    .join("\n");
}

export function itemCopyText(item: RichTextBlockModelItem): string {
  return [item.model.copyText, ...item.blocks.map(blockCopyText)]
    .filter((value) => value.length > 0)
    .join("\n");
}

export function blockSearchableText(block: RichTextBlockModelNode): string {
  if (block.kind === "list") return block.items.map(itemSearchableText).join("\n");
  return [block.model.searchableText, ...block.blocks.map(blockSearchableText)]
    .filter((value) => value.length > 0)
    .join("\n");
}

export function itemSearchableText(item: RichTextBlockModelItem): string {
  return [item.model.searchableText, ...item.blocks.map(blockSearchableText)]
    .filter((value) => value.length > 0)
    .join("\n");
}

interface WrapCluster {
  readonly spanIndex: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly width: number;
  readonly space: boolean;
}

/**
 * Split inline spans into rows of at most `width` columns without losing metadata. Rows break
 * after whitespace, so words stay whole; a word longer than a row splits at grapheme
 * boundaries. Whitespace at a break stays at the end of its row and takes no columns.
 */
export function wrapRichTextModel(model: RichTextModel, width: number): readonly RichTextModel[] {
  const columns = Math.max(1, Number.isFinite(width) ? Math.floor(width) : 1);
  const rows: WrapCluster[][] = [[]];
  let rowWidth = 0;
  const startRow = (clusters: WrapCluster[] = []): void => {
    rows.push(clusters);
    rowWidth = clusters.reduce((total, cluster) => total + cluster.width, 0);
  };
  for (let spanIndex = 0; spanIndex < model.spans.length; spanIndex += 1) {
    const span = model.spans[spanIndex];
    if (span === undefined) continue;
    const metrics = graphemeMetrics(span.text);
    for (let index = 0; index < metrics.widths.length; index += 1) {
      const start = metrics.boundaries[index] ?? span.text.length;
      const end = metrics.boundaries[index + 1] ?? span.text.length;
      const text = span.text.slice(start, end);
      const row = rows.at(-1) ?? [];
      if (isHardBreak(text)) {
        row.push({ spanIndex, start, end, text, width: 0, space: false });
        startRow();
        continue;
      }
      const space = /^\s+$/u.test(text);
      const cluster = { spanIndex, start, end, text, width: metrics.widths[index] ?? 1, space };
      if (row.length !== 0 && rowWidth + cluster.width > columns) {
        if (space) {
          row.push({ ...cluster, width: 0 });
          startRow();
          continue;
        }
        const lastSpace = row.findLastIndex((candidate) => candidate.space);
        // Carry the unfinished word to the next row, unless it already fills a row alone.
        if (lastSpace >= 0 && lastSpace < row.length - 1) {
          startRow(row.splice(lastSpace + 1));
          if (rowWidth + cluster.width > columns) startRow();
        } else {
          startRow();
        }
      }
      rows.at(-1)?.push(cluster);
      rowWidth += cluster.width;
    }
  }
  return Object.freeze(
    rows.map((row) => {
      const runs: RichTextRun[] = [];
      let previousSpan = -1;
      for (const cluster of row) {
        const span = model.spans[cluster.spanIndex];
        if (span === undefined) continue;
        const part = splitSpan(span, cluster.start, cluster.end, cluster.text);
        const previous = runs.at(-1);
        if (previous !== undefined && previousSpan === cluster.spanIndex) {
          runs[runs.length - 1] = mergeWrappedSpan(previous, part);
        } else {
          runs.push(part);
        }
        previousSpan = cluster.spanIndex;
      }
      return createRichTextModel(runs);
    }),
  );
}

/** Familiar alias for callers that describe wrapped output as lines. */
export const wrapRichTextLines = wrapRichTextModel;

function normalizeBlockList(
  blocks: readonly RichTextBlock[],
  state: NormalizationState,
  depth: number,
): readonly RichTextBlockModelNode[] {
  if (depth >= MAX_RICH_TEXT_BLOCK_DEPTH) {
    throw new RangeError(`RichText block depth exceeds ${MAX_RICH_TEXT_BLOCK_DEPTH}`);
  }
  const normalized: RichTextBlockModelNode[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const candidate: unknown = blocks[index];
    if (!isRecord(candidate)) {
      throw new TypeError(`RichText block ${String(index)} must be an object`);
    }
    normalized.push(normalizeBlock(candidate, state, depth));
  }
  return Object.freeze(normalized);
}

function normalizeBlock(
  candidate: Readonly<Record<string, unknown>>,
  state: NormalizationState,
  depth: number,
): RichTextBlockModelNode {
  incrementNode(state);
  const kind = blockKind(candidate);
  const explicitRange = sourceRange(candidate, kind);
  const start = explicitRange?.start ?? state.nextSource;
  assertBlockStart(start, state.nextSource, kind);
  const inline = normalizeInline(candidate, start, state);
  state.nextSource = Math.max(state.nextSource, start, inline.model.sourceLength);
  if (kind === "paragraph") {
    const end = Math.max(inline.model.sourceLength, explicitRange?.end ?? 0, start);
    state.nextSource = Math.max(state.nextSource, end);
    return Object.freeze({
      kind,
      model: inline.model,
      blocks: Object.freeze([]),
      items: Object.freeze([]),
      ...presentation(candidate),
      sourceStart: firstSource(inline.model, start),
      sourceEnd: lastSource(inline.model, end),
    });
  }
  if (kind === "list") {
    const items = listItems(candidate);
    const normalizedItems: RichTextBlockModelItem[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const item: unknown = items[index];
      if (!isRecord(item)) {
        throw new TypeError(`RichText list item ${String(index)} must be an object`);
      }
      normalizedItems.push(normalizeListItem(item, state, depth + 1));
    }
    const frozenItems = Object.freeze(normalizedItems);
    const end = Math.max(
      start,
      explicitRange?.end ?? 0,
      ...frozenItems.map((item) => item.sourceEnd),
    );
    state.nextSource = Math.max(state.nextSource, end);
    return Object.freeze({
      kind,
      model: emptyModel(),
      blocks: Object.freeze([]),
      items: frozenItems,
      ordered: candidate.ordered === true,
      start: boundedListStart(candidate.start),
      gap: boundedGap(candidate.gap),
      marker: candidate.marker === undefined ? undefined : boundedMarker(candidate.marker, ""),
      ...presentation(candidate),
      sourceStart: Math.min(start, ...frozenItems.map((item) => item.sourceStart)),
      sourceEnd: end,
    });
  }
  const nested = normalizeBlockList(blockChildren(candidate), state, depth + 1);
  const end = Math.max(
    start,
    explicitRange?.end ?? 0,
    inline.model.sourceLength,
    ...nested.map((block) => block.sourceEnd),
  );
  state.nextSource = Math.max(state.nextSource, end);
  return Object.freeze({
    kind,
    model: inline.model,
    blocks: nested,
    items: Object.freeze([]),
    marker: boundedMarker(candidate.marker, "│ "),
    ...presentation(candidate),
    sourceStart: Math.min(start, ...nested.map((block) => block.sourceStart)),
    sourceEnd: end,
  });
}

function normalizeListItem(
  candidate: Readonly<Record<string, unknown>>,
  state: NormalizationState,
  depth: number,
): RichTextBlockModelItem {
  incrementNode(state);
  const explicitRange = sourceRange(candidate, "item");
  const start = explicitRange?.start ?? state.nextSource;
  assertBlockStart(start, state.nextSource, "item");
  const inline = normalizeInline(candidate, start, state);
  state.nextSource = Math.max(state.nextSource, start, inline.model.sourceLength);
  const nested = normalizeBlockList(blockChildren(candidate), state, depth);
  const end = Math.max(
    start,
    explicitRange?.end ?? 0,
    inline.model.sourceLength,
    ...nested.map((block) => block.sourceEnd),
  );
  state.nextSource = Math.max(state.nextSource, end);
  return Object.freeze({
    model: inline.model,
    blocks: nested,
    marker: candidate.marker === undefined ? undefined : boundedMarker(candidate.marker, ""),
    checked: typeof candidate.checked === "boolean" ? candidate.checked : undefined,
    ...presentation(candidate),
    sourceStart: Math.min(start, ...nested.map((block) => block.sourceStart)),
    sourceEnd: end,
  });
}

function normalizeInline(
  candidate: Readonly<Record<string, unknown>>,
  start: number,
  state: NormalizationState,
): { readonly model: RichTextModel } {
  const source = candidate.spans ?? candidate.runs ?? candidate.content;
  let runs: readonly RichTextRun[];
  if (source !== undefined) {
    if (!Array.isArray(source)) throw new TypeError("RichText inline content must be an array");
    if (source.length > MAX_RICH_TEXT_RUNS) {
      throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_RUNS} runs`);
    }
    if (source.length > 0 && !source.every(isRichTextRun)) {
      throw new TypeError("RichText inline content must contain text runs");
    }
    runs = source as readonly RichTextRun[];
  } else if (candidate.text === undefined) {
    runs = [];
  } else {
    if (typeof candidate.text !== "string")
      throw new TypeError("RichText block text must be a string");
    runs = [{ text: candidate.text }];
  }
  const mapped: RichTextRun[] = [];
  let cursor = start;
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    if (run === undefined) continue;
    const range = runSourceRange(run, index);
    if (range === undefined) {
      const end = cursor + run.text.length;
      mapped.push({ ...run, sourceRange: { start: cursor, end } });
      cursor = end;
    } else {
      mapped.push(run);
      cursor = range.end;
    }
  }
  const model = createRichTextModel(mapped);
  state.textLength += model.text.length;
  if (state.textLength > MAX_RICH_TEXT_LENGTH) {
    throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_LENGTH} UTF-16 code units`);
  }
  return { model };
}

function blockChildren(candidate: Readonly<Record<string, unknown>>): readonly RichTextBlock[] {
  const source = candidate.blocks ?? candidate.children;
  if (source === undefined) return [];
  if (!Array.isArray(source)) throw new TypeError("RichText nested blocks must be an array");
  return source as readonly RichTextBlock[];
}

function blockKind(candidate: Readonly<Record<string, unknown>>): RichTextBlockKind {
  const source = candidate.kind ?? candidate.type;
  if (source === undefined) {
    if (candidate.items !== undefined) return "list";
    if (candidate.blocks !== undefined || candidate.children !== undefined) return "quote";
    return "paragraph";
  }
  if (source === "paragraph" || source === "list" || source === "quote") return source;
  throw new TypeError("RichText block kind must be paragraph, list, or quote");
}

function listItems(candidate: Readonly<Record<string, unknown>>): readonly unknown[] {
  const source = candidate.items;
  if (!Array.isArray(source)) throw new TypeError("RichText list block items must be an array");
  if (source.length > MAX_RICH_TEXT_BLOCK_ITEMS) {
    throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_BLOCK_ITEMS} list items`);
  }
  return source;
}

function presentation(candidate: Readonly<Record<string, unknown>>): Readonly<{
  readonly label?: string;
  readonly className?: string;
  readonly style?: UIStyle;
}> {
  const label = typeof candidate.label === "string" ? candidate.label : undefined;
  const className = typeof candidate.className === "string" ? candidate.className : undefined;
  const style = isUIStyle(candidate.style) ? candidate.style : undefined;
  return { label, className, style };
}

function sourceRange(
  candidate: Readonly<Record<string, unknown>>,
  kind: string,
): RichTextSourceRange | undefined {
  const value = candidate.sourceRange;
  const start = candidate.sourceStart;
  const end = candidate.sourceEnd;
  if (value === undefined && start === undefined && end === undefined) return undefined;
  if (value !== undefined && !isRichTextSourceRange(value)) {
    throw new TypeError(`RichText ${kind} source range must be an object`);
  }
  if (
    value !== undefined &&
    ((start !== undefined && start !== value.start) || (end !== undefined && end !== value.end))
  ) {
    throw new RangeError(`RichText ${kind} source range has conflicting bounds`);
  }
  const range = value ?? { start, end };
  if (
    typeof range.start !== "number" ||
    typeof range.end !== "number" ||
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.end < range.start ||
    range.end > MAX_RICH_TEXT_LENGTH
  ) {
    throw new RangeError(`RichText ${kind} source range must be ordered safe offsets`);
  }
  return { start: range.start, end: range.end };
}

function runSourceRange(run: RichTextRun, index: number): RichTextSourceRange | undefined {
  const value = run.sourceRange;
  if (value !== undefined && !isRichTextSourceRange(value)) {
    throw new TypeError(`RichText source range ${String(index)} must be an object`);
  }
  const start = run.sourceStart;
  const end = run.sourceEnd;
  if (
    value !== undefined &&
    ((start !== undefined && start !== value.start) || (end !== undefined && end !== value.end))
  ) {
    throw new RangeError(`RichText source range ${String(index)} has conflicting bounds`);
  }
  if (value !== undefined) return value;
  if (start === undefined && end === undefined) return undefined;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start
  ) {
    throw new RangeError(`RichText source range ${String(index)} must use ordered safe offsets`);
  }
  return { start, end };
}

function blockSpans(block: RichTextBlockModelNode): readonly RichTextModelSpan[] {
  return [
    ...block.model.spans,
    ...block.items.flatMap((item) => [
      ...item.model.spans,
      ...item.blocks.flatMap((child) => blockSpans(child)),
    ]),
    ...block.blocks.flatMap((child) => blockSpans(child)),
  ];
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

function mergeWrappedSpan(left: RichTextRun, right: RichTextRun): RichTextRun {
  const leftRange = left.sourceRange;
  const rightRange = right.sourceRange;
  return {
    ...left,
    text: left.text + right.text,
    ...(leftRange === undefined || rightRange === undefined
      ? {}
      : { sourceRange: { start: leftRange.start, end: rightRange.end } }),
    copyText: (left.copyText ?? "") + (right.copyText ?? ""),
  };
}

function isHardBreak(value: string): boolean {
  return /^(?:\r\n|[\r\n\u0085\u2028\u2029])$/u.test(value);
}

function incrementNode(state: NormalizationState): void {
  state.nodes += 1;
  if (state.nodes > MAX_RICH_TEXT_BLOCKS) {
    throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_BLOCKS} blocks`);
  }
}

function assertBlockStart(start: number, previousEnd: number, kind: string): void {
  if (start < previousEnd) {
    throw new RangeError(`RichText ${kind} source range is not ordered`);
  }
}

function emptyModel(): RichTextModel {
  return createRichTextModel([]);
}

function firstSource(model: RichTextModel, fallback: number): number {
  return model.spans[0]?.sourceStart ?? fallback;
}

function lastSource(model: RichTextModel, fallback: number): number {
  return model.spans.at(-1)?.sourceEnd ?? fallback;
}

function boundedGap(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_RICH_TEXT_BLOCK_GAP, Math.max(0, Math.floor(value)))
    : 0;
}

function boundedListStart(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? Math.min(value, 1_000_000)
    : 1;
}

function boundedMarker(value: unknown, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string") throw new TypeError("RichText marker must be a string");
  return boundedText(value, 4_096);
}

function boundedText(value: string, maximum = 1_000_000): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRichTextRun(value: unknown): value is RichTextRun {
  return isRecord(value) && typeof value.text === "string";
}

function isRichTextSourceRange(value: unknown): value is RichTextSourceRange {
  if (!isRecord(value)) return false;
  const start = value.start;
  const end = value.end;
  return (
    typeof start === "number" &&
    typeof end === "number" &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end >= 0
  );
}

function isUIStyle(value: unknown): value is UIStyle {
  return isRecord(value);
}
