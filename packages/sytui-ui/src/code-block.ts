import type { CatalogueComponent } from "./component-types.ts";
import type { UIElement } from "@sytui/jsx";

import { withResponsiveColumns } from "./responsive.ts";
import { boundedColumns, renderCodeBlock } from "./code-block-render.ts";
import type { CodeBlockProps } from "./code-block-types.ts";

export {
  CODE_TRUNCATION_MARKER,
  MAX_CODE_BLOCK_LINES,
  MAX_CODE_BLOCK_SOURCE_LENGTH,
  MAX_CODE_BLOCK_TOKENS,
  MAX_CODE_TOKEN_LENGTH,
  type CodeBlockPartStyles,
  type CodeBlockProps,
  type CodeHighlighter,
  type CodeHighlighterContext,
  type CodeToken,
  type CodeTokenKind,
} from "./code-block-types.ts";
export { defaultCodeHighlighter } from "./code-block-highlight.ts";

export const CodeBlock: CatalogueComponent<CodeBlockProps> = (props: CodeBlockProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => CodeBlock(resolvedProps));
  }
  return renderCodeBlock({ ...props, columns: boundedColumns(props.columns) });
};
