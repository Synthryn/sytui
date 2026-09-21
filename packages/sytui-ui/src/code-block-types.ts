import type { UIPartStyles } from "./component-types.ts";
import type { StyleClassName, UICommonProps } from "@sytui/jsx";

/** Text retained by one code surface before it is projected into rows. */
export const MAX_CODE_BLOCK_SOURCE_LENGTH = 1_000_000;
/** Maximum visible source rows admitted by the code surface. */
export const MAX_CODE_BLOCK_LINES = 4_096;
/** Maximum syntax tokens admitted by one code surface. */
export const MAX_CODE_BLOCK_TOKENS = 16_384;
/** Maximum text retained by an individual syntax token. */
export const MAX_CODE_TOKEN_LENGTH = 16_384;
export const CODE_TRUNCATION_MARKER = "code: content truncated";

export type CodeTokenKind =
  | "plain"
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "operator"
  | "punctuation"
  | "function";

/** A renderer-neutral, terminal-safe syntax token. */
export interface CodeToken {
  readonly kind: CodeTokenKind;
  readonly text: string;
  /** Optional theme utility for providers that need a token-specific palette. */
  readonly className?: StyleClassName;
}

/** Bounded context supplied to every line-level highlighter invocation. */
export interface CodeHighlighterContext {
  readonly language?: string;
  readonly lineIndex: number;
  readonly maxTokens: number;
  readonly maxTokenLength: number;
}

/**
 * A line-level highlighter provider. Providers return all source text exactly
 * once as tokens; HTML, ANSI escapes, and multiline tokens are not accepted.
 */
export type CodeHighlighter = (
  line: string,
  context: CodeHighlighterContext,
) => readonly CodeToken[];

export type CodeBlockPartStyles = UIPartStyles<"root" | "line" | "lineNumber" | "token">;

export interface CodeBlockProps extends UICommonProps {
  readonly code: string;
  readonly language?: string;
  readonly label?: string;
  readonly maxLines?: number;
  /** Terminal width used by wrapping; omitted values follow live viewport resize. */
  readonly columns?: number;
  /** Wrap long rows instead of exposing horizontal scroll. */
  readonly wrap?: boolean;
  /** First displayed source line number. */
  readonly lineNumberStart?: number;
  /** Optional visual prefix applied after source highlighting. */
  readonly linePrefix?: string;
  readonly showLineNumbers?: boolean;
  /** Keep source text selectable through the native text path. */
  readonly selectable?: boolean;
  /** Command used by the standard keyboard/pointer focus action. */
  readonly focusCommandId?: string;
  /** Command used by the standard keyboard/pointer copy action. */
  readonly copyCommandId?: string;
  /** Horizontal and vertical offsets owned by the caller's scroll state. */
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  readonly partStyles?: CodeBlockPartStyles;
  /** The caller already discarded source that cannot be retained. */
  readonly truncated?: boolean;
  /** Optional bounded line highlighter; the built-in lexer is used by default. */
  readonly highlighter?: CodeHighlighter;
  /** Keep textual markers while omitting token colour utilities. */
  readonly noColor?: boolean;
}
