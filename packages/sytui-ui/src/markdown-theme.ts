import type { StyleClassName, TextWrapProvider, UIStyle } from "@sytui/jsx";

import type {
  CodeBlockPartStyles,
  CodeHighlighter,
  CodeHighlighterContext,
  CodeToken,
} from "./code-block.ts";
import { mergeUIStyle } from "./component-helpers.ts";
import type { UIPartStyle, UIPartStyles } from "./component-types.ts";
import type { RichTextRun } from "./rich-text.ts";
import type { RichTextBlockPartStyles } from "./rich-text-blocks.ts";
import type { RichTextRowWindow } from "./rich-text-wrap.ts";
import { mergeUIClassName } from "./theme.ts";

/** A class/style override used by one Markdown semantic slot. */
export type MarkdownThemeSlot = UIPartStyle | UIStyle | StyleClassName;

/**
 * Renderer-neutral Markdown theme slots. A slot accepts either a utility class
 * name or the same typed class/style object used by catalogue part overrides.
 * Callbacks are intentionally limited to the line-level highlighter contract.
 */
export interface MarkdownTheme {
  readonly heading?: MarkdownThemeSlot;
  readonly link?: MarkdownThemeSlot;
  readonly linkUrl?: MarkdownThemeSlot;
  /** Inline code; `inlineCode` is retained as a descriptive alias. */
  readonly code?: MarkdownThemeSlot;
  readonly inlineCode?: MarkdownThemeSlot;
  readonly codeBlock?: MarkdownThemeSlot;
  readonly codeBlockBorder?: MarkdownThemeSlot;
  readonly quote?: MarkdownThemeSlot;
  readonly quoteBorder?: MarkdownThemeSlot;
  readonly hr?: MarkdownThemeSlot;
  readonly listBullet?: MarkdownThemeSlot;
  readonly bold?: MarkdownThemeSlot;
  readonly italic?: MarkdownThemeSlot;
  readonly underline?: MarkdownThemeSlot;
  /** `strikethrough` matches the upstream spelling; `strike` is concise. */
  readonly strikethrough?: MarkdownThemeSlot;
  readonly strike?: MarkdownThemeSlot;
  /** Safe per-source-line token provider used by fenced CodeBlock surfaces. */
  readonly highlightCode?: MarkdownHighlighter;
  /** Prefix applied to each rendered code-block line. Defaults to no prefix. */
  readonly codeBlockIndent?: string;
}

/**
 * Markdown syntax highlighting is deliberately line-scoped and renderer
 * neutral. ANSI/HTML-producing callbacks are not part of the public contract.
 */
export type MarkdownHighlighter = (
  line: string,
  context: CodeHighlighterContext,
) => readonly CodeToken[];

/** Named Markdown parts that may be overridden after the theme slots. */
export type MarkdownPartStyles = UIPartStyles<
  | "root"
  | "heading"
  | "link"
  | "linkUrl"
  | "code"
  | "inlineCode"
  | "codeBlock"
  | "codeBlockBorder"
  | "quote"
  | "quoteBorder"
  | "hr"
  | "listBullet"
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "strikethrough"
  | "paragraph"
  | "list"
  | "item"
  | "marker"
>;

export interface MarkdownRenderInput {
  readonly highlighter?: CodeHighlighter;
  readonly theme?: MarkdownTheme;
  readonly partStyles?: MarkdownPartStyles;
  readonly codeBlockIndent?: string;
}

export interface MarkdownRenderOptions {
  readonly highlighter: CodeHighlighter | undefined;
  readonly theme: MarkdownTheme | undefined;
  readonly partStyles: MarkdownPartStyles | undefined;
  readonly codeBlockIndent: string;
  /** Wrap provider supplied by a row-window render; viewport rendering otherwise supplies it. */
  readonly textWrap?: TextWrapProvider;
  /** Paragraph rows to materialize for a row-window render; absent means every row. */
  readonly rowWindow?: RichTextRowWindow | undefined;
}

export const DEFAULT_MARKDOWN_CODE_BLOCK_INDENT = "";

const MAX_MARKDOWN_CODE_BLOCK_INDENT = 256;
const MARKDOWN_THEME_SLOT_NAMES = Object.freeze([
  "heading",
  "link",
  "linkUrl",
  "code",
  "inlineCode",
  "codeBlock",
  "codeBlockBorder",
  "quote",
  "quoteBorder",
  "hr",
  "listBullet",
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "strike",
] as const);

export type MarkdownThemeSlotName =
  | (typeof MARKDOWN_THEME_SLOT_NAMES)[number]
  | "paragraph"
  | "list"
  | "item"
  | "marker";

export function markdownRenderOptions(input: MarkdownRenderInput): MarkdownRenderOptions {
  const theme = input.theme;
  validateMarkdownTheme(theme);
  const highlighter = input.highlighter ?? theme?.highlightCode;
  if (highlighter !== undefined && typeof highlighter !== "function") {
    throw new TypeError("Markdown highlightCode must be a line-level CodeHighlighter");
  }
  return {
    highlighter,
    theme,
    partStyles: input.partStyles,
    codeBlockIndent: boundedCodeBlockIndent(input.codeBlockIndent ?? theme?.codeBlockIndent),
  };
}

export function hasMarkdownLinkUrl(input: MarkdownRenderInput): boolean {
  return input.theme?.linkUrl !== undefined || input.partStyles?.linkUrl !== undefined;
}

export function markdownPart(
  options: MarkdownRenderOptions | undefined,
  name: MarkdownThemeSlotName,
): UIPartStyle | undefined {
  return markdownParts(options, [name]);
}

/** Merge all theme slots before applying all caller-owned part overrides. */
export function markdownParts(
  options: MarkdownRenderOptions | undefined,
  names: readonly MarkdownThemeSlotName[],
): UIPartStyle | undefined {
  if (options === undefined) return undefined;
  let result: UIPartStyle | undefined;
  for (const name of names) result = mergeMarkdownSlot(result, themePart(options.theme, name));
  for (const name of names) {
    result = mergeMarkdownSlot(result, options.partStyles?.[name]);
    if (name === "code") result = mergeMarkdownSlot(result, options.partStyles?.inlineCode);
    if (name === "strike") result = mergeMarkdownSlot(result, options.partStyles?.strikethrough);
  }
  return result;
}

export function richTextSlot(
  ...slots: readonly (UIPartStyle | undefined)[]
): Pick<RichTextRun, "className" | "style"> {
  let result: UIPartStyle | undefined;
  for (const slot of slots) result = mergeMarkdownSlot(result, slot);
  return {
    ...(result?.className === undefined ? {} : { className: result.className }),
    ...(result?.style === undefined ? {} : { style: result.style }),
  };
}

export function markdownCodePartStyles(
  options: MarkdownRenderOptions,
): CodeBlockPartStyles | undefined {
  const root = markdownPart(options, "codeBlockBorder");
  const token = markdownPart(options, "codeBlock");
  if (root === undefined && token === undefined) return undefined;
  return {
    ...(root === undefined ? {} : { root }),
    ...(token === undefined ? {} : { token }),
  };
}

export function markdownQuotePartStyles(options: MarkdownRenderOptions): RichTextBlockPartStyles {
  const quote = markdownPart(options, "quote");
  const marker = markdownParts(options, ["quoteBorder", "marker"]);
  return {
    ...(quote === undefined ? {} : { quote }),
    ...(marker === undefined ? {} : { marker }),
  };
}

export function markdownListPartStyles(options: MarkdownRenderOptions): RichTextBlockPartStyles {
  const list = markdownPart(options, "list");
  const item = markdownPart(options, "item");
  const marker = markdownParts(options, ["listBullet", "marker"]);
  return {
    ...(list === undefined ? {} : { list }),
    ...(item === undefined ? {} : { item }),
    ...(marker === undefined ? {} : { marker }),
  };
}

export function boundedCodeBlockIndent(value: string | undefined): string {
  if (value === undefined) return DEFAULT_MARKDOWN_CODE_BLOCK_INDENT;
  let result = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || codePoint === 0x7f || codePoint === 0x1b) continue;
    if (result.length + character.length > MAX_MARKDOWN_CODE_BLOCK_INDENT) break;
    result += character;
  }
  return result;
}

function validateMarkdownTheme(theme: MarkdownTheme | undefined): void {
  if (theme === undefined) return;
  for (const name of MARKDOWN_THEME_SLOT_NAMES) normalizeMarkdownSlot(theme[name], name);
  if (theme.highlightCode !== undefined && typeof theme.highlightCode !== "function") {
    throw new TypeError("Markdown theme highlightCode must be a line-level CodeHighlighter");
  }
}

function themePart(
  theme: MarkdownTheme | undefined,
  name: MarkdownThemeSlotName,
): UIPartStyle | undefined {
  if (
    theme === undefined ||
    name === "paragraph" ||
    name === "list" ||
    name === "item" ||
    name === "marker"
  ) {
    return undefined;
  }
  const slots =
    name === "code"
      ? [theme.code, theme.inlineCode]
      : name === "strike"
        ? [theme.strike, theme.strikethrough]
        : [theme[name]];
  let result: UIPartStyle | undefined;
  for (const slot of slots) result = mergeMarkdownSlot(result, normalizeMarkdownSlot(slot, name));
  return result;
}

function normalizeMarkdownSlot(
  slot: MarkdownThemeSlot | undefined,
  name: string,
): UIPartStyle | undefined {
  if (slot === undefined) return undefined;
  if (typeof slot === "string") return { className: slot };
  if (!isRecord(slot)) throw new TypeError(`Markdown theme ${name} must be a class/style slot`);
  if (isStyleObject(slot)) return { style: slot };
  const record: Readonly<Record<string, unknown>> = slot;
  const className = record.className;
  const style = record.style;
  if (className !== undefined && typeof className !== "string") {
    throw new TypeError(`Markdown theme ${name} className must be text`);
  }
  if (style !== undefined && !isStyleValue(style)) {
    throw new TypeError(`Markdown theme ${name} style must be an object`);
  }
  if (className === undefined && style === undefined) {
    throw new TypeError(`Markdown theme ${name} must be a class/style slot`);
  }
  return {
    ...(className === undefined ? {} : { className }),
    ...(style === undefined || !isStyleValue(style) ? {} : { style }),
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStyleObject(value: unknown): value is UIStyle {
  if (!isRecord(value)) return false;
  return [
    "layout",
    "paint",
    "interaction",
    "variant",
    "conditions",
    "utilities",
    "recipe",
    "glyphProfile",
  ].some((key) => key in value);
}

function isStyleValue(value: unknown): value is UIStyle {
  return isStyleObject(value) || (isRecord(value) && Object.keys(value).length === 0);
}

function mergeMarkdownSlot(
  source: UIPartStyle | undefined,
  override: UIPartStyle | undefined,
): UIPartStyle | undefined {
  if (source === undefined) return override;
  if (override === undefined) return source;
  const className = mergeUIClassName(source.className, override.className);
  const style = mergeUIStyle(source.style, override.style);
  return {
    ...(className === undefined ? {} : { className }),
    ...(style === undefined ? {} : { style }),
  };
}
