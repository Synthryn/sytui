import type { CatalogueComponent } from "./component-types.ts";
import type { MarkdownProps } from "./markdown-model.ts";
import { resolveMarkdownInput } from "./markdown-projection.ts";
import { renderCachedBlock, renderMarkdown } from "./markdown-render.ts";
import {
  renderMarkdownRowWindow as renderMarkdownRowWindowLayout,
  type MarkdownRenderedRowWindow,
} from "./markdown-layout.ts";
import type { MarkdownRenderedRowWindowOptions } from "./markdown-window.ts";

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
export type { MarkdownProps } from "./markdown-model.ts";
export type { MarkdownRenderedRowWindow } from "./markdown-layout.ts";

export function renderMarkdownRowWindow(
  input: MarkdownProps | string,
  options: MarkdownRenderedRowWindowOptions = {},
): MarkdownRenderedRowWindow {
  return renderMarkdownRowWindowLayout(input, options, renderCachedBlock);
}

/** Alias for callers that name the operation as a factory. */
export const createMarkdownRenderedRowWindow = renderMarkdownRowWindow;

/**
 * Render the deliberately small Markdown subset needed by terminal content.
 * Parsing is line-oriented and bounded; the component never delegates to an
 * unbounded HTML or browser Markdown parser.
 */
export const Markdown: CatalogueComponent<MarkdownProps> = (props: MarkdownProps) =>
  renderMarkdown(resolveMarkdownInput(props));
