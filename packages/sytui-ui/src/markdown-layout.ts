import {
  createElement,
  createViewportElement,
  TextWrapUnavailableError,
  type TextWrapProvider,
  View as NativeView,
  type UIElement,
} from "@sytui/jsx";
import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { ScrollArea } from "./scroll-area.ts";
import {
  renderUnresolvedRichTextBlocks,
  renderWrappedRichTextBlocks,
  requireTextWrap,
  type RichTextBlock,
  type RichTextBlockPartStyles,
} from "./rich-text-blocks.ts";
import { withResponsiveStyle } from "./responsive.ts";
import { mergeUIClassName } from "./theme.ts";
import {
  markdownBlockSlices,
  markdownRenderedRowWindow,
  type MarkdownRenderedBlockSlice,
  type MarkdownRenderedRowRange,
  type MarkdownRenderedRowWindowOptions,
} from "./markdown-window.ts";
import type { RichTextRowWindow } from "./rich-text-wrap.ts";
import type { MarkdownProps, ResolvedMarkdownInput } from "./markdown-model.ts";
import { resolveMarkdownInput, markdownSemanticValue } from "./markdown-projection.ts";
import {
  hasMarkdownLinkUrl,
  markdownRenderOptions,
  type MarkdownRenderOptions,
} from "./markdown-theme.ts";
import { boundedLabel } from "./markdown-validation.ts";

export interface MarkdownRenderedRowWindow extends MarkdownRenderedRowRange {
  readonly element: UIElement;
}

export type MarkdownBlockRenderer = (
  block: ResolvedMarkdownInput["blocks"][number],
  index: number,
  options: MarkdownRenderOptions,
) => UIElement;

export function renderMarkdownRowWindow(
  input: MarkdownProps | string,
  options: MarkdownRenderedRowWindowOptions = {},
  renderBlock: MarkdownBlockRenderer,
): MarkdownRenderedRowWindow {
  const props: MarkdownProps = typeof input === "string" ? { source: input } : input;
  const resolved = resolveMarkdownInput(props);
  const blocks = resolved.blocks;
  if (options.textWrap === undefined) throw new TextWrapUnavailableError();
  const textWrap = options.textWrap;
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
    textWrap,
  );
  const renderOptions = markdownRenderOptions(props);
  const selectedChildren = selectedSlices.map((slice) =>
    renderBlock(slice.block, slice.index, {
      ...renderOptions,
      textWrap,
      rowWindow: paragraphRowWindow(slice, range),
    }),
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

/** Rows kept above and below the visible window when a long paragraph is materialized. */
export const MARKDOWN_PARAGRAPH_OVERSCAN_ROWS = 32;

/**
 * The part of a paragraph worth materializing for one rendered row window:
 * the visible rows plus overscan, or `undefined` when that covers the block.
 */
function paragraphRowWindow(
  slice: MarkdownRenderedBlockSlice,
  range: MarkdownRenderedRowRange,
): RichTextRowWindow | undefined {
  if (slice.block.kind !== "paragraph") return undefined;
  const rows = slice.end - slice.start;
  const start = Math.max(0, range.start - slice.start - MARKDOWN_PARAGRAPH_OVERSCAN_ROWS);
  const end = Math.min(rows, range.end - slice.start + MARKDOWN_PARAGRAPH_OVERSCAN_ROWS);
  return start === 0 && end >= rows ? undefined : Object.freeze({ start, end });
}

export function renderMarkdownSurface(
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

export function responsiveRichTextBlocks(
  blocks: readonly RichTextBlock[],
  key: string,
  label?: string,
  partStyles?: RichTextBlockPartStyles,
  textWrap?: TextWrapProvider,
): UIElement {
  const props = {
    blocks,
    ...(label === undefined ? {} : { label }),
    ...(partStyles === undefined ? {} : { partStyles }),
  };
  const fallback = withElementKey(
    renderUnresolvedRichTextBlocks({
      ...props,
      columns: 80,
      style: withResponsiveStyle(undefined, { columns: 80, rows: 24 }),
    }),
    key,
  );
  return createViewportElement(
    (context) =>
      withElementKey(
        renderWrappedRichTextBlocks(
          {
            ...props,
            columns: context.viewport.columns,
            style: withResponsiveStyle(undefined, context.viewport),
          },
          { textWrap: textWrap ?? requireTextWrap(context) },
        ),
        key,
      ),
    undefined,
    key,
    fallback,
  );
}

export function withElementKey(element: UIElement, key: string): UIElement {
  return element.key === key
    ? element
    : createElement(element.kind, element.props, element.children, key);
}
