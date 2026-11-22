/**
 * Host-neutral contract for Rust-canonical Markdown parsing and syntax highlighting.
 *
 * Parsing, grammars and token classification are owned by the native engine; TypeScript only
 * asks a provider for a block tree or a window of token-class lines and maps them to elements.
 * Queries are pure data: a result is never an accepted-frame, selection or input authority.
 */

/** Most UTF-8 bytes of Markdown one parse admits. */
export const MARKDOWN_MAX_BYTES = 8 * 1024 * 1024;
/** Most UTF-8 bytes of code one highlight admits. */
export const HIGHLIGHT_MAX_BYTES = 16 * 1024 * 1024;
/** Most lines one highlight window materializes. */
export const HIGHLIGHT_MAX_WINDOW_LINES = 4096;

/** What a parsed Markdown node is. */
export type MarkdownNodeKind =
  | "text"
  | "inlineCode"
  | "emphasis"
  | "strong"
  | "strikethrough"
  | "link"
  | "image"
  | "softBreak"
  | "hardBreak"
  | "paragraph"
  | "heading"
  | "blockQuote"
  | "codeBlock"
  | "list"
  | "item"
  | "thematicBreak"
  | "table"
  | "tableRow"
  | "tableCell";

/** One node of a parsed Markdown document. */
export interface MarkdownNode {
  readonly kind: MarkdownNodeKind;
  /** Literal text, code or destination, by kind. */
  readonly text: string;
  /**
   * By kind: a code block's info string, a link or image title, a block quote's alert kind
   * (`note`, `tip`, `important`, `warning`, `caution`), a task item's `checked` or `unchecked`,
   * a table's comma-separated column alignments.
   */
  readonly info: string;
  /** A heading's level (1 to 6) or an ordered list's first number. */
  readonly level: number;
  /** An ordered list, a table header row, or the implicit paragraph of a tight list item. */
  readonly flag: boolean;
  /** UTF-16 offset of the node in the parsed source; set on top-level blocks only. */
  readonly start: number;
  /** UTF-16 end offset of the node in the parsed source; set on top-level blocks only. */
  readonly end: number;
  readonly children: readonly MarkdownNode[];
}

/** The theme-facing class of one highlighted token. */
export type HighlightClass =
  | "plain"
  | "comment"
  | "string"
  | "escape"
  | "number"
  | "constant"
  | "keyword"
  | "operator"
  | "punctuation"
  | "function"
  | "type"
  | "variable"
  | "property"
  | "tag"
  | "attribute"
  | "inserted"
  | "deleted"
  | "heading"
  | "invalid";

/** Every class a highlighter can return, in the order the theme documents them. */
export const HIGHLIGHT_CLASSES: readonly HighlightClass[] = Object.freeze([
  "plain",
  "comment",
  "string",
  "escape",
  "number",
  "constant",
  "keyword",
  "operator",
  "punctuation",
  "function",
  "type",
  "variable",
  "property",
  "tag",
  "attribute",
  "inserted",
  "deleted",
  "heading",
  "invalid",
]);

/** One window of lines to highlight. */
export interface HighlightRequest {
  /** A language name or alias (`ts`, `python`, `sh`); empty or unknown means plain text. */
  readonly language: string;
  /** The whole code; the provider remembers parser state so a window far down stays cheap. */
  readonly code: string;
  /** Zero-based first line of the window. */
  readonly firstLine: number;
  /** Lines in the window, `1..=HIGHLIGHT_MAX_WINDOW_LINES`. */
  readonly lineLimit: number;
  /**
   * Most lines the provider may parse only to reach the window. When the window is further
   * away the result is incomplete and a later call continues where this one stopped.
   */
  readonly parseBudget: number;
}

/** One run of text with a class. */
export interface HighlightToken {
  readonly text: string;
  readonly class: HighlightClass;
}

/** The requested window and the size of the whole input. */
export interface HighlightResult {
  /** The grammar used, or `""` when the text is plain. */
  readonly language: string;
  /** Lines in the whole input; a trailing newline does not start another line. */
  readonly totalLines: number;
  /** Whether the window is highlighted; `false` means the parse budget ran out first. */
  readonly complete: boolean;
  /** The window's lines, each as consecutive tokens whose text joined is the line. */
  readonly lines: readonly (readonly HighlightToken[])[];
}

/** Host-supplied, native-backed Markdown, highlighting and diffing. Every method is synchronous and pure. */
export interface MarkupProvider {
  /** The top-level blocks of `source`, with `start` and `end` offsets into it. */
  parseMarkdown(source: string): readonly MarkdownNode[];
  highlight(request: HighlightRequest): HighlightResult;
  /**
   * The line diff of `oldText` into `newText` as one unified hunk holding every line, each
   * prefixed by a space, `-` or `+` under an `@@ -1,n +1,m @@` header; `""` when both are empty.
   */
  diff(oldText: string, newText: string): string;
}

/** Raised when Markdown or code is rendered but the host supplied no provider. */
export class MarkupUnavailableError extends Error {
  constructor() {
    super(
      "Markdown and CodeBlock need a native markup provider: render under a SyTUI host with a native artifact",
    );
    this.name = "MarkupUnavailableError";
  }
}
