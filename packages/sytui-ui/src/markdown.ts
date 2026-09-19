import type { CatalogueComponent } from "./component-types.ts";
import {
  createElement,
  createViewportElement,
  jsx,
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { CodeBlock as CanonicalCodeBlock, type CodeHighlighter } from "./code-block.ts";
import { Text } from "./controls.ts";
import { ScrollArea } from "./scroll-area.ts";
import { RichText, type RichTextRun } from "./rich-text.ts";
import {
  RichTextBlocks,
  type RichTextBlock,
  type RichTextBlockPartStyles,
} from "./rich-text-blocks.ts";
import { Table } from "./table.ts";
import { markdownCodeLineStart, parseMarkdown } from "./markdown-parser.ts";
import { parseInline, plainInlineText, type InlineToken } from "./markdown-inline.ts";
import { withResponsiveStyle } from "./responsive.ts";
import { mergeUIClassName } from "./theme.ts";
import {
  DEFAULT_MARKDOWN_CODE_BLOCK_INDENT,
  boundedCodeBlockIndent,
  hasMarkdownLinkUrl,
  markdownCodePartStyles,
  markdownListPartStyles,
  markdownPart,
  markdownParts,
  markdownQuotePartStyles,
  markdownRenderOptions,
  richTextSlot,
  type MarkdownRenderOptions,
  type MarkdownTheme,
  type MarkdownPartStyles,
} from "./markdown-theme.ts";
import {
  MAX_MARKDOWN_LABEL_LENGTH,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MARKDOWN_TRUNCATION_MARKER,
  type MarkdownController,
  type MarkdownBlock,
  type MarkdownControllerSnapshot,
} from "./markdown-stream.ts";
import {
  markdownBlockSlices,
  markdownRenderedRowWindow,
  type MarkdownRenderedRowRange,
  type MarkdownRenderedRowWindowOptions,
} from "./markdown-window.ts";

export {
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_INLINE_NODES,
  MAX_MARKDOWN_LABEL_LENGTH,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MARKDOWN_TRUNCATION_MARKER,
  MarkdownController,
} from "./markdown-stream.ts";
export type {
  MarkdownBlock,
  MarkdownControllerMetrics,
  MarkdownControllerSnapshot,
  MarkdownListItem,
  MarkdownTableRow,
} from "./markdown-stream.ts";
export {
  DEFAULT_MARKDOWN_RENDERED_ROWS,
  MAX_MARKDOWN_RENDERED_ROWS,
  markdownBlockRowRanges,
  markdownBlockSlices,
  markdownBlockContentRows,
  markdownRenderedRowWindow,
} from "./markdown-window.ts";
export type {
  MarkdownRenderedBlockRange,
  MarkdownRenderedBlockSlice,
  MarkdownRenderedRowRange,
  MarkdownRenderedRowWindowOptions,
} from "./markdown-window.ts";
export { CODE_TRUNCATION_MARKER, CodeBlock, MAX_CODE_BLOCK_LINES } from "./code-block.ts";
export type {
  MarkdownHighlighter,
  MarkdownPartStyles,
  MarkdownTheme,
  MarkdownThemeSlotName,
  MarkdownThemeSlot,
} from "./markdown-theme.ts";

/**
 * Completed stream blocks are immutable, so their element trees can be
 * retained across append-only revisions. The weak key keeps this cache
 * bounded by the controller's retained block graph and avoids keeping direct
 * source revisions alive after their element is released.
 */
const renderedMarkdownBlocks = new WeakMap<object, UIElement>();
const renderedMarkdownCodeBlocks = new WeakMap<object, WeakMap<CodeHighlighter, UIElement>>();
const joinedMarkdownChunks = new WeakMap<readonly string[], JoinedChunkCache>();

interface JoinedChunkCache extends BoundedSource {
  readonly length: number;
  readonly source: readonly string[];
}

export interface MarkdownProps extends UICommonProps {
  /** Complete text for a replacement revision, or a growing prefix for a stream. */
  readonly source?: string;
  /** Append-only chunks; growing lists are accepted when their retained prefix is unchanged. */
  readonly chunks?: readonly string[];
  /** App-local retained parser for append-only streaming revisions. */
  readonly controller?: MarkdownController;
  readonly label?: string;
  readonly emptyLabel?: string;
  readonly streaming?: boolean;
  /** Optional bounded provider forwarded to every fenced CodeBlock surface. */
  readonly highlighter?: CodeHighlighter;
  /** Optional typed visual overrides for Markdown semantic slots. */
  readonly theme?: MarkdownTheme;
  /** Explicit named-part overrides; these take precedence over `theme`. */
  readonly partStyles?: MarkdownPartStyles;
  /** Prefix applied to every visible fenced code line. Defaults to no prefix. */
  readonly codeBlockIndent?: string;
}

/** A public UI element plus deterministic physical-row continuation facts. */
export interface MarkdownRenderedRowWindow extends MarkdownRenderedRowRange {
  readonly element: UIElement;
}

/**
 * Render a bounded physical window without splitting the Markdown source.
 * Block parsing and inline context are retained by the normal Markdown
 * surface; the scroll offset only changes which committed rows are visible.
 */
export function renderMarkdownRowWindow(
  input: MarkdownProps | string,
  options: MarkdownRenderedRowWindowOptions = {},
): MarkdownRenderedRowWindow {
  const props: MarkdownProps = typeof input === "string" ? { source: input } : input;
  const resolved = resolveMarkdownInput(props);
  const blocks = resolved.blocks;
  const range = markdownRenderedRowWindow(blocks, {
    ...options,
    includeLinkUrl: hasMarkdownLinkUrl(props),
  });
  const rows = Math.max(1, range.end - range.start);
  const columns = options.columns ?? options.width ?? 80;
  const selectedSlices = markdownBlockSlices(
    blocks,
    columns,
    range.start,
    range.end,
    hasMarkdownLinkUrl(props),
  );
  const renderOptions = markdownRenderOptions(props);
  const selectedChildren = selectedSlices.map((slice) =>
    renderCachedBlock(slice.block, slice.index, renderOptions),
  );
  if (selectedChildren.length === 0 && blocks.length === 0) {
    selectedChildren.push(Text({ text: resolved.boundedEmptyLabel, tone: "muted" }));
  }
  const localOffset = selectedSlices[0]?.offset ?? 0;
  const selectedSurface = renderMarkdownSurface(resolved, selectedChildren, {
    blank: selectedChildren.length === 0 && blocks.length > 0,
  });
  const element = ScrollArea({
    children: selectedSurface,
    label: `${boundedLabel(props.label ?? "markdown")} viewport`,
    offsetRow: localOffset,
    style: mergeLayout(props.style, {
      height: cells(rows),
      overflow: "scroll",
    }),
  });
  return Object.freeze({ ...range, element });
}

/** Alias for callers that name the operation as a factory. */
export const createMarkdownRenderedRowWindow = renderMarkdownRowWindow;

/**
 * Render the deliberately small Markdown subset needed by terminal content.
 * Parsing is line-oriented and bounded; the component never delegates to an
 * unbounded HTML or browser Markdown parser.
 */
export const Markdown: CatalogueComponent<MarkdownProps> = (props: MarkdownProps): UIElement => {
  const resolved = resolveMarkdownInput(props);
  const renderOptions = markdownRenderOptions(resolved);
  const content =
    resolved.blocks.length === 0
      ? [Text({ text: resolved.boundedEmptyLabel, tone: "muted" })]
      : resolved.blocks.map((block, index) => renderCachedBlock(block, index, renderOptions));
  return renderMarkdownSurface(resolved, content);
};

type MarkdownRestProps = Omit<
  MarkdownProps,
  | "children"
  | "source"
  | "chunks"
  | "controller"
  | "label"
  | "emptyLabel"
  | "streaming"
  | "highlighter"
  | "theme"
  | "partStyles"
  | "codeBlockIndent"
>;

interface ResolvedMarkdownInput {
  readonly children: MarkdownProps["children"];
  readonly highlighter: CodeHighlighter | undefined;
  readonly theme: MarkdownTheme | undefined;
  readonly partStyles: MarkdownPartStyles | undefined;
  readonly codeBlockIndent: string;
  readonly label: string;
  readonly boundedEmptyLabel: string;
  readonly streaming: boolean;
  readonly rest: MarkdownRestProps;
  readonly snapshot: MarkdownControllerSnapshot | undefined;
  readonly input: BoundedSource | undefined;
  readonly text: string | undefined;
  readonly blocks: readonly MarkdownBlock[];
}

function resolveMarkdownInput(props: MarkdownProps): ResolvedMarkdownInput {
  const {
    children,
    source,
    chunks,
    controller,
    label: sourceLabel,
    emptyLabel = "no content",
    streaming = false,
    highlighter,
    theme,
    partStyles,
    codeBlockIndent,
    ...rest
  } = props;
  const label = boundedLabel(sourceLabel ?? "markdown");
  const boundedEmptyLabel = boundedText(emptyLabel);
  const snapshot =
    controller === undefined ? undefined : updateController(controller, source, chunks);
  const input =
    snapshot === undefined
      ? source === undefined
        ? joinChunks(chunks)
        : boundedSource(source)
      : undefined;
  const text = snapshot === undefined ? input?.value : undefined;
  const blocks = snapshot?.blocks ?? parseBlocks(text ?? "", input?.truncated ?? false);
  return {
    children,
    highlighter,
    theme,
    partStyles,
    codeBlockIndent: boundedCodeBlockIndent(codeBlockIndent ?? theme?.codeBlockIndent),
    label,
    boundedEmptyLabel,
    streaming,
    rest,
    snapshot,
    input,
    text,
    blocks,
  };
}

function renderMarkdownSurface(
  resolved: ResolvedMarkdownInput,
  content: readonly UIElement[],
  options: Readonly<{ readonly blank?: boolean; readonly height?: number }> = {},
): UIElement {
  const children = resolved.children === undefined ? content : [...content, resolved.children];
  const blank = options.blank === true;
  const rootStyle = mergeUIStyle(
    mergeLayout(resolved.rest.style, {
      direction: "column",
      width: fraction(1),
      ...(options.height === undefined ? {} : { height: cells(options.height) }),
      overflow: resolved.rest.style?.layout?.overflow ?? "clip",
    }),
    resolved.partStyles?.root?.style,
  );
  return NativeView(
    cleanProps({
      ...resolved.rest,
      children,
      ...(resolved.partStyles?.root?.className === undefined
        ? {}
        : {
            className: mergeUIClassName(
              resolved.rest.className,
              resolved.partStyles.root.className,
            ),
          }),
      label: blank ? "" : resolved.label,
      style: rootStyle,
      semantics: {
        ...resolved.rest.semantics,
        role: "document",
        name: resolved.rest.semantics?.name ?? (blank ? "markdown" : resolved.label),
        value: blank
          ? ""
          : (resolved.rest.semantics?.value ??
            markdownSemanticValue(
              resolved.blocks,
              resolved.snapshot,
              resolved.input,
              resolved.text,
              resolved.boundedEmptyLabel,
            )),
        live: resolved.rest.semantics?.live ?? (resolved.streaming ? "polite" : "off"),
      },
    }),
  );
}

function renderCachedBlock(
  block: MarkdownBlock,
  index: number,
  options: MarkdownRenderOptions,
): UIElement {
  const cacheable =
    options.theme === undefined &&
    options.partStyles === undefined &&
    options.codeBlockIndent === DEFAULT_MARKDOWN_CODE_BLOCK_INDENT;
  if (!cacheable) return renderBlock(block, index, options);
  if (block.kind === "code" && options.highlighter !== undefined) {
    const cachedByHighlighter = renderedMarkdownCodeBlocks.get(block);
    const cached = cachedByHighlighter?.get(options.highlighter);
    if (cached !== undefined) return cached;
    const rendered = renderBlock(block, index, options);
    if (cachedByHighlighter === undefined) {
      const entries = new WeakMap<CodeHighlighter, UIElement>();
      entries.set(options.highlighter, rendered);
      renderedMarkdownCodeBlocks.set(block, entries);
    } else {
      cachedByHighlighter.set(options.highlighter, rendered);
    }
    return rendered;
  }
  const cached = renderedMarkdownBlocks.get(block);
  if (cached !== undefined) return cached;
  const rendered = renderBlock(block, index, options);
  renderedMarkdownBlocks.set(block, rendered);
  return rendered;
}

function updateController(
  controller: MarkdownController,
  source: string | undefined,
  chunks: readonly string[] | undefined,
): MarkdownControllerSnapshot {
  if (source !== undefined) return controller.setSource(source);
  if (chunks !== undefined) return controller.setChunks(chunks);
  return controller.snapshot;
}

function parseBlocks(source: string, sourceTruncated = false): readonly MarkdownBlock[] {
  return parseMarkdown(source, sourceTruncated).blocks;
}

function markdownSemanticValue(
  blocks: readonly MarkdownBlock[],
  snapshot: MarkdownControllerSnapshot | undefined,
  input: BoundedSource | undefined,
  text: string | undefined,
  emptyLabel: string,
): string {
  if (blocks.length === 0) return emptyLabel;
  if (snapshot !== undefined) return semanticValueForSnapshot(snapshot);
  if (input?.truncated) return MARKDOWN_TRUNCATION_MARKER;
  return boundedSemanticValue(text ?? "");
}

function renderBlock(
  block: MarkdownBlock,
  index: number,
  options: MarkdownRenderOptions,
): UIElement {
  const key = `markdown-block:${String(index)}:${block.kind}`;
  if (block.kind === "code") {
    const codePartStyles = markdownCodePartStyles(options);
    return jsx(
      CanonicalCodeBlock,
      {
        code: block.source,
        language: block.language,
        linePrefix: options.codeBlockIndent,
        lineNumberStart: markdownCodeLineStart(block) + 1,
        truncated: block.truncated,
        ...(options.highlighter === undefined ? {} : { highlighter: options.highlighter }),
        ...(codePartStyles === undefined ? {} : { partStyles: codePartStyles }),
      },
      key,
    );
  }
  if (block.kind === "notice") {
    return jsx(
      Text,
      {
        text: block.source,
        tone: "muted",
        semantics: {
          role: "status",
          name: "markdown truncation",
          value: block.source,
          live: "polite",
        },
      },
      key,
    );
  }
  if (block.kind === "table") {
    return jsx(
      Table,
      {
        id: `markdown-table-${String(index)}`,
        label: "markdown table",
        columns: block.columns.map((label, columnIndex) => ({
          id: `markdown-column-${String(columnIndex)}`,
          label,
        })),
        rows: block.rows.map((row, rowIndex) => ({
          id: `markdown-row-${String(rowIndex)}`,
          cells: row.cells,
        })),
      },
      key,
    );
  }
  if (block.kind === "list") {
    return renderList(block, key, index, options);
  }
  if (block.kind === "quote") {
    const tokens = parseInline(block.source);
    return responsiveRichTextBlocks(
      [{ kind: "quote", runs: richTextRuns(tokens, index, options) }],
      key,
      "quote",
      markdownQuotePartStyles(options),
    );
  }
  if (block.kind === "thematic") {
    return applyPartStyle(
      jsx(
        NativeText,
        {
          text: "---",
          style: { paint: { foreground: "muted" } },
          semantics: { role: "separator", name: "separator", value: "---" },
        },
        key,
      ),
      markdownPart(options, "hr"),
    );
  }
  const tokens = parseInline(block.source);
  if (block.kind === "heading") {
    return applyPartStyle(
      jsx(
        NativeView,
        {
          children: [responsiveInline(tokens, index, `${key}:inline`, options)],
          style: mergeLayout(undefined, {
            direction: "row",
            width: fraction(1),
            overflow: "clip",
          }),
          semantics: {
            role: "heading",
            name: plainInlineText(tokens),
            value: `level ${String(block.level)}`,
          },
        },
        key,
      ),
      markdownPart(options, "heading"),
    );
  }
  return responsiveInline(tokens, index, key, options);
}

function renderList(
  block: Extract<MarkdownBlock, { readonly kind: "list" }>,
  key: string,
  blockIndex: number,
  options: MarkdownRenderOptions,
): UIElement {
  return responsiveRichTextBlocks(
    [
      {
        kind: "list",
        ordered: block.ordered,
        ...(block.start === undefined ? {} : { start: block.start }),
        items: block.items.map((item, itemIndex) => ({
          runs: richTextRuns(parseInline(item.source), blockIndex * 4_096 + itemIndex, options),
          ...(item.checked === undefined ? {} : { checked: item.checked }),
        })),
      },
    ],
    key,
    undefined,
    markdownListPartStyles(options),
  );
}

function responsiveRichTextBlocks(
  blocks: readonly RichTextBlock[],
  key: string,
  label?: string,
  partStyles?: RichTextBlockPartStyles,
): UIElement {
  const props = {
    blocks,
    ...(label === undefined ? {} : { label }),
    ...(partStyles === undefined ? {} : { partStyles }),
  };
  const fallback = withElementKey(
    RichTextBlocks({
      ...props,
      columns: 80,
      style: withResponsiveStyle(undefined, { columns: 80, rows: 24 }),
    }),
    key,
  );
  return createViewportElement(
    ({ viewport }) =>
      withElementKey(
        RichTextBlocks({
          ...props,
          columns: viewport.columns,
          style: withResponsiveStyle(undefined, viewport),
        }),
        key,
      ),
    undefined,
    key,
    fallback,
  );
}

function withElementKey(element: UIElement, key: string): UIElement {
  return element.key === key
    ? element
    : createElement(element.kind, element.props, element.children, key);
}

function renderInline(
  tokens: readonly InlineToken[],
  blockIndex: number,
  key?: string,
  options?: MarkdownRenderOptions,
): UIElement {
  return jsx(RichText, { runs: richTextRuns(tokens, blockIndex, options), selectable: true }, key);
}

/**
 * Keep the authoring fallback as the compact inline surface, but resolve the
 * live terminal width through RichTextBlocks so long Markdown paragraphs and
 * headings wrap instead of being clipped by their row container.
 */
function responsiveInline(
  tokens: readonly InlineToken[],
  blockIndex: number,
  key: string,
  options?: MarkdownRenderOptions,
): UIElement {
  const runs = richTextRuns(tokens, blockIndex, options);
  const paragraph = options === undefined ? undefined : markdownPart(options, "paragraph");
  const fallback = applyPartStyle(renderInline(tokens, blockIndex, key, options), paragraph);
  const partStyles = paragraph === undefined ? undefined : { paragraph };
  return createViewportElement(
    ({ viewport }) =>
      withElementKey(
        RichTextBlocks({
          blocks: [{ kind: "paragraph", runs }],
          columns: viewport.columns,
          gap: 0,
          ...(partStyles === undefined ? {} : { partStyles }),
        }),
        key,
      ),
    undefined,
    key,
    fallback,
  );
}

function richTextRuns(
  tokens: readonly InlineToken[],
  blockIndex: number,
  options?: MarkdownRenderOptions,
): readonly RichTextRun[] {
  const runs: RichTextRun[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token.kind === "link") {
      runs.push({
        text: token.text,
        kind: "link",
        href: token.href,
        ...richTextSlot(markdownParts(options, ["link", "underline"])),
        linkCommandId: "markdown.open-link",
        linkActionId: linkActionId(token, blockIndex, index),
      });
      const linkUrl = markdownPart(options, "linkUrl");
      if (linkUrl !== undefined) {
        runs.push({ text: ` (${token.href})`, ...richTextSlot(linkUrl) });
      }
      continue;
    }
    if (token.kind === "emphasis") {
      runs.push({
        text: token.text,
        kind: "emphasis",
        strong: token.strong,
        ...richTextSlot(markdownPart(options, token.strong ? "bold" : "italic")),
      });
      continue;
    }
    if (token.kind === "code") {
      runs.push({
        text: token.text,
        kind: "code",
        ...richTextSlot(markdownParts(options, ["code"])),
      });
      continue;
    }
    if (token.kind === "strike") {
      runs.push({
        text: token.text,
        style: { paint: { emphasis: ["dim"] } },
        ...richTextSlot(markdownParts(options, ["strike"])),
      });
      continue;
    }
    runs.push({ text: token.text });
  }
  return runs;
}

interface BoundedSource {
  readonly truncated: boolean;
  readonly truncatedCharacters: number;
  readonly value: string;
}

function boundedSource(source: string): BoundedSource {
  const value = boundedText(source);
  return {
    truncated: value.length < source.length,
    truncatedCharacters: Math.max(0, source.length - value.length),
    value,
  };
}

function joinChunks(chunks: readonly string[] | undefined): BoundedSource {
  if (chunks === undefined || chunks.length === 0) {
    return { truncated: false, truncatedCharacters: 0, value: "" };
  }
  const cached = joinedMarkdownChunks.get(chunks);
  if (cached !== undefined && canReuseJoinedChunks(chunks, cached)) {
    if (chunks.length === cached.length) return cached;
    return appendJoinedChunks(chunks, cached);
  }
  return joinChunksFromStart(chunks);
}

function joinChunksFromStart(chunks: readonly string[]): BoundedSource {
  const retained: string[] = [];
  let length = 0;
  let truncatedCharacters = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    if (length >= MAX_MARKDOWN_SOURCE_LENGTH) {
      truncatedCharacters += chunk.length;
      continue;
    }
    const accepted = chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - length);
    if (accepted.length > 0) retained.push(accepted);
    length += accepted.length;
    truncatedCharacters += chunk.length - accepted.length;
  }
  const result = {
    truncated: truncatedCharacters > 0,
    truncatedCharacters,
    value: retained.join(""),
  };
  joinedMarkdownChunks.set(chunks, {
    ...result,
    length: chunks.length,
    source: chunks,
  });
  return result;
}

function canReuseJoinedChunks(chunks: readonly string[], cached: JoinedChunkCache): boolean {
  if (chunks.length < cached.length) return false;
  // A caller that preserves the array identity opts into the documented
  // append-only stream contract. The retained source is bounded, but the
  // caller-owned chunk list can contain an unbounded discarded tail; do not
  // retain a second copy of that list just to validate a later revision.
  if (chunks !== cached.source) return false;
  if (chunks.length > cached.length) return true;
  return joinedChunksMatch(chunks, cached);
}

function joinedChunksMatch(chunks: readonly string[], cached: JoinedChunkCache): boolean {
  let sourceOffset = 0;
  let totalLength = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    totalLength += chunk.length;
    if (sourceOffset >= cached.value.length) continue;
    const available = Math.min(chunk.length, cached.value.length - sourceOffset);
    if (chunk.slice(0, available) !== cached.value.slice(sourceOffset, sourceOffset + available)) {
      return false;
    }
    sourceOffset += available;
  }
  return (
    sourceOffset === cached.value.length &&
    totalLength === cached.value.length + cached.truncatedCharacters
  );
}

function appendJoinedChunks(chunks: readonly string[], cached: JoinedChunkCache): BoundedSource {
  let value = cached.value;
  let length = value.length;
  let truncatedCharacters = cached.truncatedCharacters;
  for (let index = cached.length; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    if (length >= MAX_MARKDOWN_SOURCE_LENGTH) {
      truncatedCharacters += chunk.length;
      continue;
    }
    const accepted = chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - length);
    value += accepted;
    length += accepted.length;
    truncatedCharacters += chunk.length - accepted.length;
  }
  const result = {
    truncated: truncatedCharacters > 0,
    truncatedCharacters,
    value,
  };
  joinedMarkdownChunks.set(chunks, {
    ...result,
    length: chunks.length,
    source: chunks,
  });
  return result;
}

function semanticValueForSnapshot(snapshot: MarkdownControllerSnapshot): string {
  if (snapshot.truncated) return MARKDOWN_TRUNCATION_MARKER;
  if (snapshot.metrics.parsedCharacters <= MAX_MARKDOWN_LABEL_LENGTH) {
    return boundedSemanticValue(snapshot.source);
  }
  // Long retained streams use a bounded block summary instead of flattening the source chain.
  const first = snapshot.blocks[0];
  if (first === undefined) return "";
  if (!snapshot.complete && snapshot.blocks.length === 1) return "";
  if (first.kind === "code") return boundedSemanticValue(first.language ?? "code");
  if (first.kind === "thematic") return "---";
  if (first.kind === "table") {
    return boundedSemanticValue(
      [first.columns.join(" | "), ...first.rows.map((row) => row.cells.join(" | "))].join("\n"),
    );
  }
  if (first.kind === "list") {
    return boundedSemanticValue(
      first.items
        .map((item, index) => `${first.ordered ? `${String(index + 1)}. ` : "- "}${item.source}`)
        .join("\n"),
    );
  }
  return boundedSemanticValue(first.source);
}

function boundedText(value: string, maximum = MAX_MARKDOWN_SOURCE_LENGTH): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedLabel(value: string): string {
  const bounded = boundedText(value.trim(), MAX_MARKDOWN_LABEL_LENGTH);
  return bounded.length === 0 ? "markdown" : bounded;
}

function boundedSemanticValue(value: string): string {
  return boundedText(value, 65_536);
}

function linkActionId(
  token: Extract<InlineToken, { readonly kind: "link" }>,
  blockIndex: number,
  index: number,
): bigint {
  let hash = 14_695_981_039_346_656_037n;
  const source = `${String(blockIndex)}\u0000${String(index)}\u0000${token.text}\u0000${token.href}`;
  for (let offset = 0; offset < source.length; offset += 1) {
    hash ^= BigInt(source.charCodeAt(offset));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return hash === 0n || hash === 1n ? 2n : hash;
}
