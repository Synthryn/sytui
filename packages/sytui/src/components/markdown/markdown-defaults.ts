import type { CodeBlockProps } from "../code-block/index.ts";

/** The classes of every element `Markdown` draws; each is replaceable through `classes`. */
export interface MarkdownClasses {
  /** The whole document: a column of blocks. */
  readonly root: string;
  readonly paragraph: string;
  readonly heading1: string;
  readonly heading2: string;
  readonly heading3: string;
  readonly heading4: string;
  readonly heading5: string;
  readonly heading6: string;
  readonly strong: string;
  readonly emphasis: string;
  readonly strikethrough: string;
  /** An inline code span: a chip. */
  readonly inlineCode: string;
  readonly link: string;
  /** The label standing in for an image. */
  readonly image: string;
  readonly blockQuote: string;
  /** The title line of a GFM alert, such as `Note`. */
  readonly alertTitle: string;
  /** Added to `blockQuote` for each GFM alert kind. */
  readonly alertNote: string;
  readonly alertTip: string;
  readonly alertImportant: string;
  readonly alertWarning: string;
  readonly alertCaution: string;
  /** An unordered list. */
  readonly list: string;
  /** The `ol` element of a numbered list. */
  readonly orderedList: string;
  readonly item: string;
  /** The bullet, number or task box before an item. */
  readonly itemMarker: string;
  /** The column of blocks beside the marker. */
  readonly itemBody: string;
  readonly thematicBreak: string;
  readonly table: string;
  readonly tableHead: string;
  readonly tableBody: string;
  readonly tableRow: string;
  /** A body row, its cells under each other, in a table too narrow for columns. */
  readonly tableStackedRow: string;
  readonly tableHeaderCell: string;
  readonly tableCell: string;
  /** Added to a cell in a column the source gives no alignment: the side its text starts on. */
  readonly alignStart: string;
  /** Added to a cell in a column aligned left, center or right. */
  readonly alignLeft: string;
  readonly alignCenter: string;
  readonly alignRight: string;
  /** Added to the `className` of every fenced code block. */
  readonly codeBlock: string;
}

/** What the glyphs before list items are. */
export interface MarkdownMarkers {
  /** Bullets by nesting depth; the last one repeats. */
  readonly bullets: readonly string[];
  /** Text after an ordered item's number. */
  readonly orderedSuffix: string;
  /** Draw a task item's box as a read-only checkbox; off draws `taskChecked` and `taskUnchecked`. */
  readonly taskBox: boolean;
  /** The text of a checked task item: its marker without `taskBox`, and what a rendered copy holds. */
  readonly taskChecked: string;
  readonly taskUnchecked: string;
}

/** Every default of `Markdown`; a prop, when given, replaces the value of the same name. */
export interface MarkdownDefaults {
  /** The source may still grow: only its trailing open block is parsed again on each change. */
  readonly streaming: boolean;
  /** What copying returns: the `source` Markdown or the `rendered` text. */
  readonly copyAs: "rendered" | "source";
  /** The document takes focus and answers the copy key. */
  readonly copyable: boolean;
  /** The key that copies a focused document: a key name with optional `ctrl+`, `shift+` and `alt+` prefixes. */
  readonly copyKey: string;
  /** Parts of a link are pressable. */
  readonly linksPressable: boolean;
  readonly markers: MarkdownMarkers;
  /** The text standing in for an image. */
  readonly imageLabel: (alt: string) => string;
  /** The title line of a GFM alert. */
  readonly alertTitle: (kind: string) => string;
  /** Props every fenced code block gets before the block's own. */
  readonly codeBlock: Partial<CodeBlockProps>;
}

export const MARKDOWN_CLASSES: MarkdownClasses = Object.freeze({
  root: "flex flex-col gap-1",
  paragraph: "text-foreground",
  heading1: "text-3xl font-bold text-foreground",
  heading2: "text-2xl font-bold text-foreground",
  heading3: "text-xl font-bold text-foreground",
  heading4: "text-lg font-bold text-foreground",
  heading5: "text-base font-bold text-foreground",
  heading6: "text-sm font-bold text-muted-foreground",
  strong: "font-bold",
  emphasis: "italic",
  strikethrough: "line-through text-muted-foreground",
  inlineCode: "font-mono bg-secondary text-secondary-foreground rounded-md px-1",
  link: "text-ring underline",
  image: "text-muted-foreground italic",
  blockQuote: "border-s ps-2 text-muted-foreground flex flex-col",
  alertTitle: "font-bold",
  alertNote: "text-ring",
  alertTip: "text-ring",
  alertImportant: "text-ring",
  alertWarning: "text-destructive",
  alertCaution: "text-destructive",
  list: "flex flex-col",
  orderedList: "flex flex-col",
  item: "flex flex-row gap-1",
  itemMarker: "text-muted-foreground",
  itemBody: "flex flex-col flex-1",
  thematicBreak: "border-border",
  table: "flex flex-col",
  // With pixels the line is drawn at the foot of its row: the text moves half a row down, as in Table.
  tableHead: "flex flex-col border-b border-border pixel:*:translate-y-[0.5lh]",
  tableBody: "flex flex-col pixel:*:translate-y-[0.5lh]",
  tableRow: "flex flex-row items-start gap-3",
  // A `tr` keeps its cells apart, which between stacked cells would be a blank line.
  tableStackedRow: "flex flex-col gap-0 pb-1",
  tableHeaderCell: "basis-0 min-w-0 font-bold",
  tableCell: "basis-0 min-w-0",
  alignStart: "text-start",
  alignLeft: "text-left",
  alignCenter: "text-center",
  alignRight: "text-right",
  codeBlock: "",
});

export const MARKDOWN_DEFAULTS: MarkdownDefaults = Object.freeze({
  streaming: false,
  copyAs: "rendered",
  copyable: true,
  copyKey: "y",
  linksPressable: true,
  markers: Object.freeze({
    bullets: Object.freeze(["\u2022", "\u25e6", "\u25aa"]),
    orderedSuffix: ".",
    taskBox: true,
    taskChecked: "[x]",
    taskUnchecked: "[ ]",
  }),
  imageLabel: (alt: string) => (alt === "" ? "[image]" : `[image: ${alt}]`),
  alertTitle: (kind: string) => `${kind.slice(0, 1).toUpperCase()}${kind.slice(1)}`,
  codeBlock: Object.freeze({ showLanguage: true, copyButton: true }),
});
