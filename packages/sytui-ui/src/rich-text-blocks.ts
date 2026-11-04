import { graphemeMetrics } from "@sytui/controllers";
import {
  createViewportElement,
  jsx,
  TextWrapUnavailableError,
  View as NativeView,
  type RenderContext as ViewportRenderContext,
  type TextWrapProvider,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";

import type { CatalogueComponent } from "./component-types.ts";
import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { Text } from "./controls.ts";
import { RichText, type RichTextModel } from "./rich-text.ts";
import { mergeUIClassName } from "./theme.ts";
import { wrapRichText, type RichTextRowWindow } from "./rich-text-wrap.ts";
import {
  blockText,
  createRichTextBlocksModel,
  itemText,
  type RichTextBlockModelItem,
  type RichTextBlockModelNode,
  type RichTextBlockPartStyles,
  type RichTextBlocksModel,
  type RichTextBlocksProps,
} from "./rich-text-block-model.ts";

export {
  MAX_RICH_TEXT_BLOCKS,
  MAX_RICH_TEXT_BLOCK_DEPTH,
  MAX_RICH_TEXT_BLOCK_GAP,
  MAX_RICH_TEXT_BLOCK_ITEMS,
  createRichTextBlocksModel,
  copyRichTextBlocks,
  blockCopyText,
  blockSearchableText,
  blockText,
  itemCopyText,
  itemSearchableText,
  itemText,
} from "./rich-text-block-model.ts";
export type {
  RichTextBlock,
  RichTextBlockKind,
  RichTextBlockModelItem,
  RichTextBlockModelNode,
  RichTextBlockPartStyles,
  RichTextBlocksModel,
  RichTextBlocksProps,
  RichTextListBlock,
  RichTextListItem,
  RichTextParagraphBlock,
  RichTextQuoteBlock,
} from "./rich-text-block-model.ts";

/** Native wrapping for one render: the provider plus an optional top-level paragraph row window. */
export interface RichTextBlocksWrapping {
  readonly textWrap: TextWrapProvider;
  /**
   * Physical rows of the first top-level paragraph to materialize. Rows outside
   * the window are neither requested from Rust nor built in JavaScript; spacers
   * keep the paragraph's full height.
   */
  readonly rowWindow?: RichTextRowWindow;
}

/** Render structured rich text while retaining the inline model's ranges. */
export const RichTextBlocks: CatalogueComponent<RichTextBlocksProps> = (
  props: RichTextBlocksProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => RichTextBlocks(resolvedProps));
  }
  const resolved = { ...props, columns: boundedColumns(props.columns) };
  if (props.wrap === false) return renderRichTextBlocks(resolved, undefined);
  return deferredWrappedBlocks(resolved);
};

/**
 * Wrapped rich text takes its Rust wrap provider from the live viewport render
 * context, so a host without native wrapping fails closed. The fallback is the
 * unwrapped surface for contexts that never resolve viewport elements.
 */
function deferredWrappedBlocks(props: RichTextBlocksProps): UIElement {
  const fallback = renderRichTextBlocks(props, undefined);
  return createViewportElement(
    (context) => renderRichTextBlocks(props, { textWrap: requireTextWrap(context) }),
    undefined,
    fallback.key,
    fallback,
  );
}

/** The provider the host supplied for this render, or a typed refusal. */
export function requireTextWrap(context: ViewportRenderContext): TextWrapProvider {
  if (context.textWrap === undefined) throw new TextWrapUnavailableError();
  return context.textWrap;
}

/** The wrap-styled, single-row surface used until a host resolves the viewport. */
export function renderUnresolvedRichTextBlocks(props: RichTextBlocksProps): UIElement {
  return renderRichTextBlocks(
    { ...props, columns: boundedColumns(props.columns ?? 80) },
    undefined,
  );
}

/** Render wrapped blocks with an already-resolved provider, as Markdown does inside its viewport factory. */
export function renderWrappedRichTextBlocks(
  props: RichTextBlocksProps,
  wrapping: RichTextBlocksWrapping,
): UIElement {
  return renderRichTextBlocks({ ...props, columns: boundedColumns(props.columns ?? 80) }, wrapping);
}

function renderRichTextBlocks(
  props: RichTextBlocksProps,
  wrapping: RichTextBlocksWrapping | undefined,
): UIElement {
  const {
    children,
    blocks,
    label: sourceLabel,
    selectable = true,
    selection,
    search,
    gap = 1,
    wrap = true,
    noColor = false,
    partStyles,
    columns: sourceColumns,
    ...rest
  } = props;
  const columns = boundedColumns(sourceColumns ?? 80);
  const label = boundedLabel(sourceLabel);
  const model = createRichTextBlocksModel(blocks);
  const safeSelection = selection === undefined ? undefined : checkedSelection(selection, model);
  const context: RenderContext = {
    noColor,
    partStyles,
    search,
    selectable,
    selection: safeSelection,
    columns,
    wrap,
    wrapping,
  };
  const rootStyle = mergeLayout(rest.style, {
    direction: "column",
    width: rest.style?.layout?.width ?? fraction(1),
    overflow: rest.style?.layout?.overflow ?? "clip",
    overflowX: rest.style?.layout?.overflowX ?? (wrap ? "clip" : "scroll"),
    gap: boundedGap(gap),
  });
  return NativeView(
    cleanProps({
      ...rest,
      children: [
        ...model.blocks.map((block, index) => renderBlock(block, index, [index], context)),
        ...(children === undefined ? [] : [children]),
      ],
      className: mergeUIClassName(rest.className, partStyles?.root?.className),
      label,
      style: mergeUIStyle(rootStyle, partStyles?.root?.style),
      semantics: {
        ...rest.semantics,
        role: "document",
        name: rest.semantics?.name ?? label,
        value: rest.semantics?.value ?? boundedSemanticValue(model.text),
      },
    }),
  );
}

interface RenderContext {
  readonly noColor: boolean;
  readonly partStyles: RichTextBlockPartStyles | undefined;
  readonly search: RichTextBlocksProps["search"];
  readonly selectable: boolean;
  readonly selection: RichTextBlocksProps["selection"];
  readonly columns: number;
  readonly wrap: boolean;
  /** Provider for wrapped rows; absent for unwrapped text and for the pre-resolution fallback. */
  readonly wrapping: RichTextBlocksWrapping | undefined;
}

function renderBlock(
  block: RichTextBlockModelNode,
  index: number,
  path: readonly number[],
  context: RenderContext,
): UIElement {
  if (block.kind === "paragraph") return renderParagraph(block, index, path, context);
  if (block.kind === "list") return renderList(block, index, path, context);
  return renderQuote(block, index, path, context);
}

function renderParagraph(
  block: RichTextBlockModelNode,
  index: number,
  path: readonly number[],
  context: RenderContext,
): UIElement {
  const element = inlineFlow({
    className: block.className,
    key: nodeKey(block, index, path),
    label: block.label ?? "paragraph",
    model: block.model,
    style: block.style,
    width: context.columns,
    context,
    rowWindow: path.length === 1 ? context.wrapping?.rowWindow : undefined,
  });
  return applyPartStyle(element, context.partStyles?.paragraph);
}

interface InlineFlowOptions {
  readonly className?: string;
  readonly context: RenderContext;
  readonly key: string;
  readonly label: string;
  readonly model: RichTextModel;
  readonly rowWindow?: RichTextRowWindow | undefined;
  readonly style?: UIStyle;
  readonly width: number;
}

interface FlowRows {
  readonly totalRows: number;
  readonly firstRow: number;
  readonly rows: readonly RichTextModel[];
}

function flowRows(options: InlineFlowOptions): FlowRows {
  const wrapping = options.context.wrapping;
  // Without a provider the surface is the unwrapped, wrap-styled fallback of a viewport element.
  if (!options.context.wrap || wrapping === undefined) {
    return { totalRows: 1, firstRow: 0, rows: [options.model] };
  }
  return wrapRichText(options.model, options.width, wrapping.textWrap, options.rowWindow);
}

function inlineFlow(options: InlineFlowOptions): UIElement {
  const { totalRows, firstRow, rows } = flowRows(options);
  const lineChildren = rows.map((model, index) =>
    jsx(
      RichText,
      {
        label: options.label,
        spans: model.spans,
        selectable: options.context.selectable,
        noColor: options.context.noColor,
        ...(options.context.selection === undefined
          ? {}
          : { selection: blockSelection(options.context.selection, model) }),
        ...(options.context.search === undefined ? {} : { search: options.context.search }),
        style: mergeLayout(undefined, {
          width: fraction(1),
          overflow: options.context.wrap ? "clip" : "scroll",
          overflowX: options.context.wrap ? "clip" : "scroll",
        }),
      },
      `${options.key}:line:${String(firstRow + index)}`,
    ),
  );
  const windowed = firstRow > 0 || firstRow + rows.length < totalRows;
  if (lineChildren.length === 1 && !windowed) return lineChildren[0] ?? RichText({ spans: [] });
  return jsx(
    NativeView,
    cleanProps({
      children: [
        ...rowSpacer(options.key, "before", firstRow),
        ...lineChildren,
        ...rowSpacer(options.key, "after", totalRows - firstRow - rows.length),
      ],
      ...(options.className === undefined
        ? {}
        : { className: mergeUIClassName(undefined, options.className) }),
      label: options.label,
      style: mergeLayout(options.style, {
        direction: "column",
        width: options.style?.layout?.width ?? fraction(1),
        overflow: options.style?.layout?.overflow ?? "clip",
        overflowX: options.style?.layout?.overflowX ?? "clip",
      }),
    }),
    options.key,
  );
}

/** Blank rows standing in for wrapped rows outside the materialized window. */
function rowSpacer(key: string, side: "after" | "before", rows: number): readonly UIElement[] {
  if (rows <= 0) return [];
  return [
    jsx(
      NativeView,
      { style: mergeLayout(undefined, { width: fraction(1), height: cells(rows) }) },
      `${key}:${side}`,
    ),
  ];
}

function renderList(
  block: RichTextBlockModelNode,
  index: number,
  path: readonly number[],
  context: RenderContext,
): UIElement {
  const items = block.items.map((item, itemIndex) =>
    renderListItem(item, itemIndex, [...path, itemIndex], block, context),
  );
  const element = jsx(
    NativeView,
    cleanProps({
      children: items,
      className: block.className,
      label: block.label ?? (block.ordered ? "ordered list" : "unordered list"),
      style: mergeLayout(
        mergeLayout(block.style, {
          direction: "column",
          width: block.style?.layout?.width ?? fraction(1),
          overflow: block.style?.layout?.overflow ?? "clip",
          overflowX: block.style?.layout?.overflowX ?? (context.wrap ? "clip" : "scroll"),
        }),
        { gap: boundedGap(block.gap) },
      ),
      semantics: {
        role: "list",
        name: block.label ?? (block.ordered ? "ordered list" : "unordered list"),
        value: boundedSemanticValue(blockText(block)),
      },
    }),
    nodeKey(block, index, path),
  );
  return applyPartStyle(element, context.partStyles?.list);
}

function renderListItem(
  item: RichTextBlockModelItem,
  index: number,
  path: readonly number[],
  list: RichTextBlockModelNode,
  context: RenderContext,
): UIElement {
  const marker = item.marker ?? defaultListMarker(list, item, index);
  const markerElement = markerText(marker, path, context);
  const itemContext = {
    ...context,
    columns: contentWidth(context.columns, marker),
  };
  const inline =
    item.model.spans.length === 0 ? undefined : inlineItem(item, itemContext, itemContext.columns);
  const nested = item.blocks.map((block, childIndex) =>
    renderBlock(block, childIndex, [...path, childIndex], itemContext),
  );
  const body = jsx(
    NativeView,
    cleanProps({
      children: [...(inline === undefined ? [] : [inline]), ...nested],
      style: mergeLayout(undefined, {
        direction: "column",
        width: fraction(1),
        overflow: context.wrap ? "clip" : "scroll",
      }),
    }),
    `rich-text-item-body:${path.join(".")}`,
  );
  const element = jsx(
    NativeView,
    cleanProps({
      children: [markerElement, body],
      className: item.className,
      label: item.label ?? `list item ${String(index + 1)}`,
      style: mergeLayout(item.style, {
        direction: "row",
        width: item.style?.layout?.width ?? fraction(1),
        overflow: item.style?.layout?.overflow ?? "clip",
        overflowX: item.style?.layout?.overflowX ?? (context.wrap ? "clip" : "scroll"),
      }),
      semantics: {
        role: "listitem",
        name: item.label ?? `list item ${String(index + 1)}`,
        value: boundedSemanticValue(itemText(item)),
      },
    }),
    `rich-text-item:${path.join(".")}`,
  );
  return applyPartStyle(element, context.partStyles?.item);
}

function renderQuote(
  block: RichTextBlockModelNode,
  index: number,
  path: readonly number[],
  context: RenderContext,
): UIElement {
  const marker = block.marker ?? "│ ";
  const quoteContext = {
    ...context,
    columns: contentWidth(context.columns, marker),
  };
  const own =
    block.model.spans.length === 0
      ? []
      : [quoteLine(inlineBlock(block, quoteContext, quoteContext.columns), marker, path, context)];
  const nested = block.blocks.map((child, childIndex) =>
    quoteLine(
      renderBlock(child, childIndex, [...path, childIndex], quoteContext),
      marker,
      [...path, childIndex],
      context,
    ),
  );
  const element = jsx(
    NativeView,
    cleanProps({
      children: [...own, ...nested],
      className: block.className,
      label: block.label ?? "quote",
      style: mergeLayout(block.style, {
        direction: "column",
        width: block.style?.layout?.width ?? fraction(1),
        overflow: block.style?.layout?.overflow ?? "clip",
        overflowX: block.style?.layout?.overflowX ?? (context.wrap ? "clip" : "scroll"),
      }),
      semantics: {
        role: "region",
        name: block.label ?? "quote",
        value: boundedSemanticValue(blockText(block)),
      },
    }),
    nodeKey(block, index, path),
  );
  return applyPartStyle(element, context.partStyles?.quote);
}

function quoteLine(
  content: UIElement,
  marker: string,
  path: readonly number[],
  context: RenderContext,
): UIElement {
  return jsx(
    NativeView,
    cleanProps({
      children: [markerText(marker, path, context), content],
      style: mergeLayout(undefined, {
        direction: "row",
        width: fraction(1),
        overflow: context.wrap ? "clip" : "scroll",
      }),
    }),
    `rich-text-quote-line:${path.join(".")}`,
  );
}

function contentWidth(columns: number, marker: string): number {
  const markerWidth = graphemeMetrics(marker).widths.reduce((total, width) => total + width, 0);
  return Math.max(1, columns - markerWidth);
}

function markerText(marker: string, path: readonly number[], context: RenderContext): UIElement {
  return applyPartStyle(
    jsx(
      Text,
      {
        text: marker,
        selectable: false,
        ...(context.noColor ? {} : { tone: "muted" as const }),
      },
      `rich-text-marker:${path.join(".")}`,
    ),
    context.partStyles?.marker,
  );
}

function inlineBlock(
  block: RichTextBlockModelNode,
  context: RenderContext,
  width: number,
): UIElement {
  return inlineFlow({
    context,
    key: `rich-text-quote-inline:${String(block.sourceStart)}:${String(block.sourceEnd)}`,
    label: block.label ?? "quote",
    model: block.model,
    width,
  });
}

function inlineItem(
  item: RichTextBlockModelItem,
  context: RenderContext,
  width: number,
): UIElement {
  return inlineFlow({
    context,
    key: `rich-text-list-inline:${String(item.sourceStart)}:${String(item.sourceEnd)}`,
    label: item.label ?? "list item",
    model: item.model,
    width,
  });
}

function defaultListMarker(
  list: RichTextBlockModelNode,
  item: RichTextBlockModelItem,
  index: number,
): string {
  const check = item.checked === undefined ? "" : item.checked ? "[x] " : "[ ] ";
  if (list.marker !== undefined) return `${list.marker}${check}`;
  return list.ordered ? `${String((list.start ?? 1) + index)}. ${check}` : `- ${check}`;
}

function blockSelection(
  selection: NonNullable<RichTextBlocksProps["selection"]>,
  model: { readonly sourceLength: number },
): RichTextBlocksProps["selection"] {
  if (model.sourceLength === 0 || selection.start >= model.sourceLength) return undefined;
  const end = Math.min(selection.end, model.sourceLength);
  return end > selection.start ? { start: selection.start, end } : undefined;
}

function checkedSelection(
  selection: NonNullable<RichTextBlocksProps["selection"]>,
  model: RichTextBlocksModel,
): NonNullable<RichTextBlocksProps["selection"]> {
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

function boundedLabel(value: string | undefined): string {
  const source = value?.trim() ?? "";
  return source.length === 0 ? "rich text" : boundedText(source, 4_096);
}

function boundedSemanticValue(value: string): string {
  return boundedText(value, 65_536);
}

function boundedText(value: string, maximum: number): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedGap(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(256, Math.max(0, Math.floor(value)))
    : 0;
}

function nodeKey(block: RichTextBlockModelNode, index: number, path: readonly number[]): string {
  return `rich-text-block:${block.kind}:${String(block.sourceStart)}:${String(block.sourceEnd)}:${path.join(".")}:${String(index)}`;
}
