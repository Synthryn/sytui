export const MARKDOWN_MAX_BYTES = 8 * 1024 * 1024;
export const HIGHLIGHT_MAX_BYTES = 16 * 1024 * 1024;
export const HIGHLIGHT_MAX_WINDOW_LINES = 4096;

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
  | "tableCell"
  | "footnote";

export interface MarkdownNode {
  readonly kind: MarkdownNodeKind;
  /** Literal text, code or destination, by kind. */
  readonly text: string;
  /**
   * By kind: a code block's info string, a link or image title, a block quote's alert kind
   * (`note`, `tip`, `important`, `warning`, `caution`), a task item's `checked` or `unchecked`,
   * a table's comma-separated column alignments, a footnote's label, and that label again on the
   * text that refers to it.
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

export interface HighlightToken {
  readonly text: string;
  readonly class: HighlightClass;
}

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

/** Every method is synchronous and pure. */
export interface MarkupProvider {
  /**
   * The top-level blocks of `source`, with `start` and `end` offsets into it. A footnote stands
   * where the source defines it, used or not; `MarkdownStream` puts the used ones at the end.
   */
  parseMarkdown(source: string): readonly MarkdownNode[];
  highlight(request: HighlightRequest): HighlightResult;
  /**
   * The line diff of `oldText` into `newText` as one unified hunk holding every line, each
   * prefixed by a space, `-` or `+` under an `@@ -1,n +1,m @@` header; `""` when both are empty.
   */
  diff(oldText: string, newText: string): string;
  /** Why the bytes are not a picture the engine can draw; `undefined` when they decode. */
  imageError?(data: Uint8Array): string | undefined;
}

export class MarkupUnavailableError extends Error {
  constructor() {
    super(
      "Markdown and CodeBlock need a native markup provider: render under a SyTUI host with a native artifact",
    );
    this.name = "MarkupUnavailableError";
  }
}
