import type { UICommonProps, UIElement } from "@sytui/jsx";

import type { CodeHighlighter } from "./code-block.ts";
import type { MarkdownBlock } from "./markdown-parser.ts";
import type { MarkdownController, MarkdownControllerSnapshot } from "./markdown-stream.ts";
import type { MarkdownPartStyles, MarkdownTheme } from "./markdown-theme.ts";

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

export type MarkdownRestProps = Omit<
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

export interface ResolvedMarkdownInput {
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

export interface BoundedSource {
  readonly truncated: boolean;
  readonly truncatedCharacters: number;
  readonly value: string;
}

export interface JoinedChunkCache extends BoundedSource {
  readonly length: number;
  readonly source: readonly string[];
}

export const renderedMarkdownBlocks = new WeakMap<object, UIElement>();
export const renderedMarkdownCodeBlocks = new WeakMap<
  object,
  WeakMap<CodeHighlighter, UIElement>
>();
export const joinedMarkdownChunks = new WeakMap<readonly string[], JoinedChunkCache>();
