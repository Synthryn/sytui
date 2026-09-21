import {
  createElement,
  createViewportElement,
  View as NativeView,
  type UIElement,
} from "@sytui/jsx";
import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { ScrollArea } from "./scroll-area.ts";
import {
  RichTextBlocks,
  type RichTextBlock,
  type RichTextBlockPartStyles,
} from "./rich-text-blocks.ts";
import { withResponsiveStyle } from "./responsive.ts";
import { mergeUIClassName } from "./theme.ts";
import {
  markdownBlockSlices,
  markdownRenderedRowWindow,
  type MarkdownRenderedRowRange,
  type MarkdownRenderedRowWindowOptions,
} from "./markdown-window.ts";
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
    renderBlock(slice.block, slice.index, renderOptions),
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

export function withElementKey(element: UIElement, key: string): UIElement {
  return element.key === key
    ? element
    : createElement(element.kind, element.props, element.children, key);
}
