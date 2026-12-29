import { createElement, type ReactNode } from "react";
import { Icon } from "../icon/index.ts";
import { usePixelRoute } from "../shared/route.ts";
import type { HighlightClass } from "../../jsx/index.ts";
import { defineStrings } from "../shared/strings.ts";

/** The classes of every element a `CodeBlock` draws; each is replaceable through `classes`. */
export interface CodeBlockClasses {
  /** The block: a column of an optional label and the lines. */
  readonly root: string;
  /** The row above the lines holding the language label and the copy button. */
  readonly header: string;
  /** The language label in the header (when `showLanguage` is set). */
  readonly label: string;
  /** One line: gutter and code side by side. */
  readonly line: string;
  /** A line named in `highlightLines`, added to `line`. */
  readonly lineHighlighted: string;
  /** The line-number column, drawn only with `lineNumbers`; never part of a copy. */
  readonly gutter: string;
  /** The code of one line. */
  readonly code: string;
  /** Added to every token run: code stays in the monospace face wherever `tokens` are replaced. */
  readonly token: string;
  /** Added to `code` when `wrap` is off: the line is clipped, not folded. */
  readonly codeClipped: string;
  /** Added to `code` when `wrap` is on: the runs of a line flow onto further rows. */
  readonly codeWrapped: string;
  /** Added to every token run when `wrap` is on: a run wider than the line breaks inside itself instead of being clipped. */
  readonly tokenWrapped: string;
  /** The note under a capped block that says how many lines are hidden. */
  readonly more: string;
  /** Token classes by highlight class; theme tokens by default. */
  readonly tokens: Readonly<Record<HighlightClass, string>>;
}

export type CodeCopyState = "idle" | "copied" | "sent" | "failed";

/** Every default of `CodeBlock`; a prop, when given, replaces the value of the same name. */
export interface CodeBlockDefaults {
  /** Draw a line-number gutter. */
  readonly lineNumbers: boolean;
  /** Fold long lines onto further rows; off clips them at the block's edge. */
  readonly wrap: boolean;
  /** Draw the language name above the lines. */
  readonly showLanguage: boolean;
  /** Draw a button above the lines that copies the whole code. */
  readonly copyButton: boolean;
  /**
   * The label of the copy button, for a moment after a copy: `copied` where the terminal is known
   * to take clipboard writes, `sent` where it only may.
   */
  readonly copyLabel: (state: CodeCopyState, locale?: string) => string;
  /** The icon before the copy label: text is drawn in its own run so the label keeps the interface face; `""` for none. */
  readonly copyIcon: (state: CodeCopyState) => ReactNode;
  /** How long the copy button reads as copied, in milliseconds. */
  readonly copiedForMs: number;
  /** The number of the first line in the gutter. */
  readonly firstLineNumber: number;
  /** Most lines drawn when no `range` is given; the rest are summarized by `moreLabel`. */
  readonly maxLines: number;
  /** Most lines the highlighter may parse only to reach the drawn window, per render. */
  readonly parseBudget: number;
  /** Text between the gutter and the code. */
  readonly gutterGap: string;
  /** The note under a capped block, which a press opens; receives the hidden line count. */
  readonly moreLabel: (hidden: number, locale?: string) => string;
}

/** Default token classes: theme tokens only, so one `@theme` re-skins every code block. */
const TOKEN_CLASSES: Readonly<Record<HighlightClass, string>> = Object.freeze({
  plain: "text-foreground",
  comment: "text-muted-foreground italic",
  string: "text-success",
  escape: "text-success font-bold",
  number: "text-warning",
  constant: "text-warning italic",
  keyword: "text-ring font-bold",
  operator: "text-muted-foreground",
  punctuation: "text-muted-foreground",
  function: "text-foreground font-bold",
  type: "text-ring italic",
  variable: "text-foreground",
  property: "text-foreground italic",
  tag: "text-ring",
  attribute: "text-ring italic",
  inserted: "text-success",
  deleted: "text-destructive",
  heading: "text-ring font-bold",
  invalid: "text-destructive underline",
});

export const CODE_BLOCK_CLASSES: CodeBlockClasses = Object.freeze({
  root: "flex flex-col bg-card rounded-lg px-2 py-1",
  header: "flex flex-row items-center gap-2",
  label: "flex-1 min-w-0 text-muted-foreground",
  line: "flex flex-row",
  lineHighlighted: "bg-accent forced-colors:underline",
  gutter: "shrink-0 font-mono text-muted-foreground text-right",
  code: "grow min-w-0 flex flex-row",
  token: "font-mono",
  codeClipped: "flex-nowrap overflow-hidden text-ellipsis",
  codeWrapped: "flex-wrap min-w-0",
  tokenWrapped: "min-w-0 break-words",
  more: "text-muted-foreground italic data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[hovered]:bg-hover data-[hovered]:text-foreground",
  tokens: TOKEN_CLASSES,
});

const codeString = defineStrings("codeBlock", {
  en: {
    copy: "Copy",
    copied: "Copied",
    sent: "Sent",
    failed: "Failed",
    moreLine: "\u2026 {count} more line",
    moreLines: "\u2026 {count} more lines",
  },
  de: {
    copy: "Kopieren",
    copied: "Kopiert",
    sent: "Gesendet",
    failed: "Fehlgeschlagen",
    moreLine: "\u2026 {count} weitere Zeile",
    moreLines: "\u2026 {count} weitere Zeilen",
  },
  ja: {
    copy: "コピー",
    copied: "コピーしました",
    sent: "送信しました",
    failed: "失敗しました",
    moreLine: "\u2026 他{count}行",
    moreLines: "\u2026 他{count}行",
  },
  he: {
    copy: "העתק",
    copied: "הועתק",
    sent: "נשלח",
    failed: "נכשל",
    moreLine: "\u2026 עוד שורה {count}",
    moreLines: "\u2026 עוד {count} שורות",
  },
});

const COPY_SIGNS = {
  idle: ["copy", ""],
  copied: ["check", "√"],
  sent: ["check", "√"],
  failed: ["close", "×"],
} as const;

/** The bundled icon on pixels. Cells have no clear copy character, so the label stands alone. */
function CopySign({ state }: { readonly state: CodeCopyState }): ReactNode {
  const [name, text] = COPY_SIGNS[state];
  if (usePixelRoute()) return createElement(Icon, { name });
  return text === "" ? null : createElement("span", null, text);
}

export const CODE_BLOCK_DEFAULTS: CodeBlockDefaults = Object.freeze({
  lineNumbers: false,
  wrap: false,
  showLanguage: false,
  copyButton: false,
  copyLabel: (state: CodeCopyState, locale = "en") =>
    codeString(locale, state === "idle" ? "copy" : state),
  copyIcon: (state: CodeCopyState) => createElement(CopySign, { state }),
  copiedForMs: 2000,
  firstLineNumber: 1,
  maxLines: 500,
  parseBudget: 1000,
  gutterGap: " ",
  moreLabel: (hidden: number, locale = "en") =>
    codeString(locale, hidden === 1 ? "moreLine" : "moreLines").replace("{count}", String(hidden)),
});
