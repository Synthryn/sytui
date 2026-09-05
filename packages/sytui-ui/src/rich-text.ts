import { graphemeSegments } from "@sytui/controllers";
import { isSafeHyperlinkUri } from "@sytui/core";
import {
  createElement,
  View as NativeView,
  isSafeLinkDisplay,
  type StyleClassName,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UIStyle,
} from "@sytui/jsx";

import {
  appendEmphasis,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergePaint,
  withRole,
} from "./component-helpers.ts";
import { actionBindings, cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import type { CatalogueComponent, TextProps } from "./component-types.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { RichTextBlocks } from "./rich-text-blocks.ts";
import type { RichTextBlock, RichTextBlockPartStyles } from "./rich-text-block-model.ts";

/** Maximum number of inline runs admitted by one RichText surface. */
export const MAX_RICH_TEXT_RUNS = 512;
/** Maximum UTF-16 code units retained by one RichText surface. */
export const MAX_RICH_TEXT_LENGTH = 1_000_000;
/** Maximum UTF-16 code units copied into the accessibility value. */
export const MAX_RICH_TEXT_SEMANTIC_VALUE = 4_096;
/** Maximum literal query size admitted by the optional rich-text search. */
export const MAX_RICH_TEXT_SEARCH_QUERY_LENGTH = 4_096;
/** Maximum matches retained by one rich-text search. */
export const MAX_RICH_TEXT_SEARCH_MATCHES = 4_096;
const MAX_RICH_TEXT_LABEL_LENGTH = 4_096;

export type RichTextSpanKind = "text" | "emphasis" | "link" | "code";

/** A source range in the stable UTF-16 coordinate space used by UI text. */
export interface RichTextSourceRange {
  readonly start: number;
  readonly end: number;
}

/** A bounded, renderer-neutral search query for an inline surface. */
export interface RichTextSearchOptions {
  readonly query?: string;
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly maxMatches?: number;
}

/** A literal match mapped back to the owning inline source range. */
export interface RichTextSearchMatch {
  readonly start: number;
  readonly end: number;
  readonly spanIndex: number;
}

export interface RichTextSearchResult {
  readonly query: string;
  readonly matches: readonly RichTextSearchMatch[];
  readonly truncated: boolean;
}

export interface RichTextRun {
  readonly text: string;
  /** Optional inline semantic kind; omitted runs are ordinary text. */
  readonly kind?: RichTextSpanKind;
  readonly className?: StyleClassName;
  readonly style?: UIStyle;
  readonly tone?: TextProps["tone"];
  /** Safe URI used when `kind` is `link` (or inferred from this field). */
  readonly href?: string;
  /** Stable UTF-16 source range; omitted ranges are assigned contiguously. */
  readonly sourceRange?: RichTextSourceRange;
  /** Convenience spelling for callers that already store frame ranges. */
  readonly sourceStart?: number;
  readonly sourceEnd?: number;
  /** Text copied for this span; defaults to its visible text. */
  readonly copyText?: string;
  /** Exclude this span from literal search without hiding it from copy/a11y. */
  readonly searchable?: boolean;
  /** Per-span opt-out from terminal selection metadata. */
  readonly selectable?: boolean;
  /** Strong emphasis uses bold; ordinary emphasis uses italic. */
  readonly strong?: boolean;
  /** Optional action namespace used by composed content surfaces. */
  readonly linkCommandId?: string;
  /** Optional stable action identity used by composed content surfaces. */
  readonly linkActionId?: UIKey;
}

/** Alias used by callers that prefer the inline-span vocabulary. */
export type RichTextSpan = RichTextRun;

/** Normalized immutable data shared by rendering, copy, and search paths. */
export interface RichTextModelSpan extends RichTextSpan {
  readonly kind: RichTextSpanKind;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly copyText: string;
}

export interface RichTextModel {
  readonly spans: readonly RichTextModelSpan[];
  readonly text: string;
  readonly copyText: string;
  readonly searchableText: string;
  readonly sourceLength: number;
}

interface RichTextPropsBase extends UICommonProps {
  readonly label?: string;
  /** Mark the whole surface selectable unless a span opts out. */
  readonly selectable?: boolean;
  /** Suppress generated colour while retaining emphasis and link affordances. */
  readonly noColor?: boolean;
  /** Structured block spelling; when supplied it takes precedence over runs. */
  readonly blocks?: readonly RichTextBlock[];
  readonly columns?: number;
  readonly gap?: number;
  readonly wrap?: boolean;
  readonly partStyles?: RichTextBlockPartStyles;
  /** Optional source selection used to mark intersecting spans. */
  readonly selection?: RichTextSourceRange;
  /** Optional literal search query or bounded search options. */
  readonly search?: string | RichTextSearchOptions;
}

export type RichTextProps = RichTextPropsBase &
  (
    | {
        /** Existing run spelling retained for compatibility with catalogue callers. */
        readonly runs: readonly RichTextRun[];
        readonly spans?: readonly RichTextSpan[];
        readonly blocks?: undefined;
      }
    | {
        /** Inline-span spelling; when supplied it takes precedence over `runs`. */
        readonly runs?: readonly RichTextRun[];
        readonly spans: readonly RichTextSpan[];
        readonly blocks?: undefined;
      }
    | {
        readonly blocks: readonly RichTextBlock[];
        readonly runs?: readonly RichTextRun[];
        readonly spans?: readonly RichTextSpan[];
      }
  );

/**
 * Compose bounded inline text runs without introducing a second renderer.
 * Each run is a normal Text node, so themes, utility classes, Unicode width,
 * clipping, and semantic frame output stay on the canonical JSX path.
 */
export const RichText: CatalogueComponent<RichTextProps> = (props: RichTextProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => RichText(resolvedProps));
  }
  const {
    children,
    label = "rich text",
    runs,
    spans,
    selectable = true,
    noColor = false,
    blocks,
    columns,
    gap,
    wrap,
    partStyles,
    selection,
    search,
    ...rest
  } = props;
  if (blocks !== undefined) {
    return RichTextBlocks({
      ...rest,
      children,
      blocks,
      label,
      selectable,
      noColor,
      columns,
      gap,
      wrap,
      partStyles,
      selection,
      search,
    });
  }
  const model = createRichTextModel(spans ?? runs ?? []);
  const safeSelection = selection === undefined ? undefined : sourceSelection(selection, model);
  const searchResult =
    search === undefined ? undefined : findRichTextMatches(model, searchOptions(search));
  const matchedSpans = new Set(searchResult?.matches.map((match) => match.spanIndex));
  const safeLabel = boundedText(label, MAX_RICH_TEXT_LABEL_LENGTH, "rich text");
  const semanticValue = boundedText(model.text, MAX_RICH_TEXT_SEMANTIC_VALUE, "");
  return NativeView(
    cleanProps({
      ...rest,
      children: [
        ...model.spans.map((span, index) =>
          renderSpan(span, index, selectable, safeSelection, matchedSpans.has(index), noColor),
        ),
        ...(children === undefined ? [] : [children]),
      ],
      label: safeLabel,
      style: mergeLayout(rest.style, {
        direction: "row",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
        ...(rest.style?.layout?.overflowX === undefined
          ? {}
          : { overflowX: rest.style.layout.overflowX }),
        ...(rest.style?.layout?.overflowY === undefined
          ? {}
          : { overflowY: rest.style.layout.overflowY }),
      }),
      semantics: {
        ...withRole(rest.semantics, "document", safeLabel),
        value: rest.semantics?.value ?? semanticValue,
      },
    }),
  );
};

/** Normalize immutable inline spans and assign stable contiguous source ranges. */
export function createRichTextModel(runs: readonly RichTextRun[]): RichTextModel {
  const source = admitRichTextRuns(runs);
  const joinedText = source.map((run) => run.text).join("");
  const boundaries = graphemeBoundaries(joinedText);
  const normalized: RichTextModelSpan[] = [];
  const searchableParts: string[] = [];
  let displayCursor = 0;
  let sourceCursor = 0;
  for (let index = 0; index < source.length; index += 1) {
    const run = source[index];
    if (run === undefined) continue;
    const normalizedSpan = normalizeRichTextSpan(
      run,
      index,
      sourceCursor,
      displayCursor,
      boundaries,
    );
    const { range, nextDisplayOffset, copyText, kind, href } = normalizedSpan;
    const searchable = run.searchable !== false;
    if (searchable) searchableParts.push(run.text);
    const retained = { ...run };
    if (href === undefined) delete retained.href;
    normalized.push(
      Object.freeze({
        ...retained,
        kind,
        ...(href === undefined ? {} : { href }),
        sourceStart: range.start,
        sourceEnd: range.end,
        sourceRange: Object.freeze({ start: range.start, end: range.end }),
        copyText,
      }),
    );
    sourceCursor = range.end;
    displayCursor = nextDisplayOffset;
  }
  const spans = Object.freeze(normalized);
  return Object.freeze({
    spans,
    text: joinedText,
    copyText: boundedCopyText(spans.map((span) => span.copyText).join("")),
    searchableText: boundedCopyText(searchableParts.join("")),
    sourceLength: sourceCursor,
  });
}

function admitRichTextRuns(runs: readonly RichTextRun[]): RichTextRun[] {
  if (!Array.isArray(runs)) throw new TypeError("RichText runs must be an array");
  if (runs.length > MAX_RICH_TEXT_RUNS) {
    throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_RUNS} runs`);
  }
  const source: RichTextRun[] = [];
  let textLength = 0;
  for (let index = 0; index < runs.length; index += 1) {
    const candidate: unknown = runs[index];
    if (!isRichTextRun(candidate)) {
      throw new TypeError(`RichText run ${String(index)} must be an object`);
    }
    validateRichTextRun(candidate, index);
    if (candidate.text.length === 0) continue;
    textLength += candidate.text.length;
    if (textLength > MAX_RICH_TEXT_LENGTH) {
      throw new RangeError(`RichText accepts at most ${MAX_RICH_TEXT_LENGTH} UTF-16 code units`);
    }
    source.push(candidate);
  }
  return source;
}

function normalizeRichTextSpan(
  run: RichTextRun,
  index: number,
  sourceCursor: number,
  displayCursor: number,
  boundaries: ReadonlySet<number>,
): Readonly<{
  readonly copyText: string;
  readonly href: string | undefined;
  readonly kind: RichTextSpanKind;
  readonly nextDisplayOffset: number;
  readonly range: RichTextSourceRange;
}> {
  const range = sourceRangeFor(run, sourceCursor, index);
  if (range.start < sourceCursor || range.end <= range.start) {
    throw new RangeError(`RichText source range ${String(index)} is not ordered`);
  }
  if (range.end > MAX_RICH_TEXT_LENGTH) {
    throw new RangeError(`RichText source range ${String(index)} exceeds the text limit`);
  }
  const nextDisplayOffset = displayCursor + run.text.length;
  if (!boundaries.has(nextDisplayOffset)) {
    throw new RangeError(`RichText run ${String(index)} splits a grapheme cluster`);
  }
  return {
    copyText: boundedCopyText(run.copyText ?? run.text),
    href: linkHref(run),
    kind: spanKind(run),
    nextDisplayOffset,
    range,
  };
}

function validateRichTextRun(run: RichTextRun, index: number): void {
  if (run.kind !== undefined && !isRichTextSpanKind(run.kind)) {
    throw new TypeError(`RichText run ${String(index)} has an unsupported kind`);
  }
  if (run.searchable !== undefined && typeof run.searchable !== "boolean") {
    throw new TypeError(`RichText run ${String(index)} searchable flag must be boolean`);
  }
  if (run.selectable !== undefined && typeof run.selectable !== "boolean") {
    throw new TypeError(`RichText run ${String(index)} selectable flag must be boolean`);
  }
  if (run.strong !== undefined && typeof run.strong !== "boolean") {
    throw new TypeError(`RichText run ${String(index)} strong flag must be boolean`);
  }
  if (run.linkCommandId !== undefined && typeof run.linkCommandId !== "string") {
    throw new TypeError(`RichText run ${String(index)} link command must be text`);
  }
  if (run.linkCommandId !== undefined && run.linkCommandId.length > 256) {
    throw new RangeError(`RichText run ${String(index)} link command is too long`);
  }
  if (
    run.linkActionId !== undefined &&
    typeof run.linkActionId !== "string" &&
    typeof run.linkActionId !== "number" &&
    typeof run.linkActionId !== "bigint"
  ) {
    throw new TypeError(`RichText run ${String(index)} link action ID is invalid`);
  }
  if (run.copyText !== undefined && typeof run.copyText !== "string") {
    throw new TypeError(`RichText run ${String(index)} copyText must be text`);
  }
}

/** Search inline source text without regex execution or mutable state. */
export function findRichTextMatches(
  model: RichTextModel,
  options: RichTextSearchOptions | string = {},
): RichTextSearchResult {
  const normalized = typeof options === "string" ? { query: options } : options;
  if (normalized.query !== undefined && typeof normalized.query !== "string") {
    throw new TypeError("RichText search query must be text");
  }
  const query = boundedText(normalized.query ?? "", MAX_RICH_TEXT_SEARCH_QUERY_LENGTH, "");
  if (query.length === 0)
    return Object.freeze({ query, matches: Object.freeze([]), truncated: false });
  const maxMatches = boundedMaximum(
    normalized.maxMatches ?? MAX_RICH_TEXT_SEARCH_MATCHES,
    MAX_RICH_TEXT_SEARCH_MATCHES,
  );
  const expression = new RegExp(
    escapeRegExp(query),
    normalized.caseSensitive === true ? "gu" : "giu",
  );
  const matches: RichTextSearchMatch[] = [];
  let truncated = false;
  for (let spanIndex = 0; spanIndex < model.spans.length; spanIndex += 1) {
    const span = model.spans[spanIndex];
    if (span === undefined || span.searchable === false) continue;
    expression.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = expression.exec(span.text)) !== null) {
      const start = span.sourceStart + found.index;
      const end = start + found[0].length;
      if (
        !normalized.wholeWord ||
        wholeWord(span.text, found.index, found.index + found[0].length)
      ) {
        if (matches.length >= maxMatches) {
          truncated = true;
          break;
        }
        matches.push(Object.freeze({ start, end, spanIndex }));
      }
      if (found[0].length === 0) expression.lastIndex += 1;
    }
    if (truncated) break;
  }
  return Object.freeze({ query, matches: Object.freeze(matches), truncated });
}

/** Copy all or a source-selected subset without reparsing inline markup. */
export function copyRichText(model: RichTextModel, selection?: RichTextSourceRange): string {
  if (selection === undefined) return model.copyText;
  const range = sourceSelection(selection, model);
  let result = "";
  for (const span of model.spans) {
    if (span.sourceStart >= range.end || span.sourceEnd <= range.start) continue;
    if (range.start <= span.sourceStart && range.end >= span.sourceEnd) {
      result += span.copyText;
      continue;
    }
    const localStart = Math.max(0, range.start - span.sourceStart);
    const localEnd = Math.min(span.text.length, range.end - span.sourceStart);
    if (
      span.sourceEnd - span.sourceStart === span.text.length &&
      span.copyText.length === span.text.length
    ) {
      result += span.copyText.slice(localStart, localEnd);
    } else result += span.copyText;
  }
  return result;
}

function renderSpan(
  span: RichTextModelSpan,
  index: number,
  selectable: boolean,
  selection: RichTextSourceRange | undefined,
  searchMatch: boolean,
  noColor: boolean,
): UIElement {
  const selected =
    selection !== undefined && span.sourceStart < selection.end && selection.start < span.sourceEnd;
  const link = span.kind === "link" ? linkHref(span) : undefined;
  const style = spanStyle(span, selected, searchMatch, noColor);
  const text = Text({
    text: span.text,
    selectable: selectable && span.selectable !== false,
    ...(span.className === undefined ? {} : { className: span.className }),
    ...(style === undefined ? {} : { style }),
    ...(span.tone === undefined || noColor ? {} : { tone: span.tone }),
    ...(link === undefined
      ? {}
      : {
          style: mergeInteraction(style, { disabled: false, focusable: true }),
          semantics: { role: "link" as const, name: span.text, value: link },
          bindings: actionBindings(
            span.linkCommandId ?? "rich-text.open-link",
            `open ${span.text}`,
            false,
            ["Enter", " "],
            linkActionIdForSpan(span, index),
          ),
        }),
  });
  return createElement(
    "text",
    {
      ...text.props,
      kind: span.kind,
      sourceStart: span.sourceStart,
      sourceEnd: span.sourceEnd,
      ...(link === undefined ? {} : { href: link }),
      copyText: span.copyText,
      searchable: span.searchable !== false,
      selected,
      searchMatch,
    },
    undefined,
    `rich-text:${String(span.sourceStart)}:${String(span.sourceEnd)}:${String(index)}`,
  );
}

function spanStyle(
  span: RichTextModelSpan,
  selected: boolean,
  searchMatch: boolean,
  noColor: boolean,
): UIStyle | undefined {
  let style = span.style;
  if (span.kind === "link") {
    style = mergePaint(style, {
      ...(noColor ? {} : { foreground: style?.paint?.foreground ?? "accent" }),
      emphasis: appendEmphasis(style?.paint?.emphasis, "underline"),
    });
  } else if (span.kind === "code") {
    style = mergePaint(style, { emphasis: appendEmphasis(style?.paint?.emphasis, "dim") });
  } else if (span.kind === "emphasis") {
    style = mergePaint(style, {
      emphasis: appendEmphasis(style?.paint?.emphasis, span.strong ? "bold" : "italic"),
    });
  }
  if (selected) {
    style = mergePaint(style, {
      ...(noColor ? {} : { background: "selection" }),
      emphasis: appendEmphasis(style?.paint?.emphasis, "inverse"),
    });
  } else if (searchMatch) {
    style = mergePaint(style, { emphasis: appendEmphasis(style?.paint?.emphasis, "underline") });
  }
  return style;
}

function sourceRangeFor(
  run: RichTextRun,
  fallbackStart: number,
  index: number,
): RichTextSourceRange {
  if (run.sourceRange !== undefined && !isRichTextSourceRange(run.sourceRange)) {
    throw new TypeError(`RichText source range ${String(index)} must be an object`);
  }
  const fromObject = run.sourceRange;
  if (
    fromObject !== undefined &&
    (fromObject === null || typeof fromObject !== "object" || Array.isArray(fromObject))
  ) {
    throw new TypeError(`RichText source range ${String(index)} must be an object`);
  }
  const hasStart = run.sourceStart !== undefined;
  const hasEnd = run.sourceEnd !== undefined;
  if (fromObject !== undefined && (hasStart || hasEnd)) {
    if (run.sourceStart !== fromObject.start || run.sourceEnd !== fromObject.end) {
      throw new RangeError(`RichText source range ${String(index)} has conflicting bounds`);
    }
  }
  const start = fromObject?.start ?? run.sourceStart ?? fallbackStart;
  const end = fromObject?.end ?? run.sourceEnd ?? start + run.text.length;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < 0) {
    throw new RangeError(`RichText source range ${String(index)} must use safe offsets`);
  }
  return { start, end };
}

function isRichTextSourceRange(value: unknown): value is RichTextSourceRange {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as { readonly start?: unknown; readonly end?: unknown };
  return Number.isSafeInteger(candidate.start) && Number.isSafeInteger(candidate.end);
}

function spanKind(run: RichTextRun): RichTextSpanKind {
  if (run.kind === "link") return linkHref(run) === undefined ? "text" : "link";
  if (run.kind !== undefined) return run.kind;
  return linkHref(run) === undefined ? "text" : "link";
}

function isRichTextSpanKind(value: unknown): value is RichTextSpanKind {
  return value === "text" || value === "emphasis" || value === "link" || value === "code";
}

function isRichTextRun(value: unknown): value is RichTextRun {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { readonly text?: unknown }).text === "string"
  );
}

function linkHref(run: RichTextRun): string | undefined {
  if (run.kind !== undefined && run.kind !== "link") return undefined;
  const href = run.href;
  if (href === undefined) return undefined;
  if (href === undefined || !isSafeHyperlinkUri(href) || !isSafeLinkDisplay(run.text))
    return undefined;
  return href;
}

function graphemeBoundaries(value: string): ReadonlySet<number> {
  const boundaries = new Set<number>([0]);
  for (const segment of graphemeSegments(value)) boundaries.add(segment.end);
  return boundaries;
}

function sourceSelection(
  selection: RichTextSourceRange,
  model: RichTextModel,
): RichTextSourceRange {
  if (
    !Number.isSafeInteger(selection.start) ||
    !Number.isSafeInteger(selection.end) ||
    selection.start < 0 ||
    selection.end < selection.start ||
    selection.end > model.sourceLength
  ) {
    throw new RangeError("RichText selection must be an ordered bounded source range");
  }
  return Object.freeze({ start: selection.start, end: selection.end });
}

function searchOptions(value: string | RichTextSearchOptions): RichTextSearchOptions {
  return typeof value === "string" ? { query: value } : value;
}

function boundedMaximum(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError("RichText search limit is invalid");
  return Math.min(value, maximum);
}

function boundedCopyText(value: string): string {
  if (value.length <= MAX_RICH_TEXT_LENGTH) return value;
  const result = value.slice(0, MAX_RICH_TEXT_LENGTH);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function wholeWord(text: string, start: number, end: number): boolean {
  return !wordCharacter(text.codePointAt(start - 1)) && !wordCharacter(text.codePointAt(end));
}

function wordCharacter(value: number | undefined): boolean {
  if (value === undefined) return false;
  return /[\p{L}\p{N}_]/u.test(String.fromCodePoint(value));
}

function richTextLinkActionId(span: RichTextModelSpan, index: number): bigint {
  return hashLinkActionId(
    `${String(index)}\u0000${String(span.sourceStart)}\u0000${span.text}\u0000${span.href ?? ""}`,
  );
}

function linkActionIdForSpan(span: RichTextModelSpan, index: number): UIKey {
  if (span.linkActionId === undefined) return richTextLinkActionId(span, index);
  return hashLinkActionId(
    `${String(span.linkActionId)}\u0000${String(span.sourceStart)}\u0000${String(span.sourceEnd)}\u0000${String(index)}`,
  );
}

function hashLinkActionId(source: string): bigint {
  let hash = 14_695_981_039_346_656_037n;
  for (let offset = 0; offset < source.length; offset += 1) {
    hash ^= BigInt(source.charCodeAt(offset));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return hash === 0n || hash === 1n ? 2n : hash;
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const source = value.trim().length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const result = source.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}
