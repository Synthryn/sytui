import type { HighlightClass } from "../../jsx/index.ts";
import { CODE_BLOCK_CLASSES } from "../code-block/index.ts";
import { defineStrings } from "../shared/strings.ts";

/** The classes of every element a `DiffView` draws; each is replaceable through `classes`. */
export interface DiffViewClasses {
  /** The view: a column of rows. */
  readonly root: string;
  /** The file row naming the old and new file. */
  readonly file: string;
  /** The `@@` row opening a hunk. */
  readonly hunk: string;
  /** One row: gutters, marker and code side by side (unified) or two sides (split). */
  readonly line: string;
  /** One side of a split row, added to `line`'s children. */
  readonly side: string;
  /** Added to a row or side holding an added line. */
  readonly lineAdded: string;
  /** Added to a row or side holding a removed line. */
  readonly lineRemoved: string;
  /** Added to a split side with no line opposite a change. */
  readonly sideEmpty: string;
  /** A line-number column; never part of a copy. */
  readonly gutter: string;
  /** The `+`, `-` or space before the code; never part of a copy. */
  readonly marker: string;
  readonly markerAdded: string;
  readonly markerRemoved: string;
  /** Added to the changed words of an edited line. */
  readonly wordAdded: string;
  readonly wordRemoved: string;
  /** The note after a last line without a line break. */
  readonly noNewline: string;
  /** The code of one line. */
  readonly code: string;
  /** Added to `code` when long lines are clipped. */
  readonly codeClipped: string;
  /** Added to `code` with `wrap`. */
  readonly codeWrapped: string;
  /** Added to every token run: code stays in the monospace face wherever `tokens` are replaced. */
  readonly token: string;
  /** The button standing for a folded run of unchanged lines. */
  readonly collapsed: string;
  /** The button under a capped view that says how many rows are hidden and draws more. */
  readonly more: string;
  /** The note of a diff with no changed line. */
  readonly empty: string;
  /** Token classes by highlight class; code block tokens by default. */
  readonly tokens: Readonly<Record<HighlightClass, string>>;
}

/** Every default of `DiffView`; a prop, when given, replaces the value of the same name. */
export interface DiffViewDefaults {
  /** `"split"` shows old and new side by side when there is room, else unified. */
  readonly mode: "unified" | "split";
  /** Narrowest view in columns that keeps `"split"`; narrower falls back to unified. */
  readonly splitMinWidth: number;
  /** Unchanged lines kept around a change; longer runs fold. `Infinity` folds nothing. */
  readonly context: number;
  readonly lineNumbers: boolean;
  /** Fold long lines onto further rows; off clips them. */
  readonly wrap: boolean;
  /** Draw a row naming each file of a patch. */
  readonly fileHeaders: boolean;
  /** Most rows drawn when no `range` is given. */
  readonly maxRows: number;
  /** Most lines the highlighter may parse only to reach the drawn window, per render. */
  readonly parseBudget: number;
  /** Text between a gutter and what follows. */
  readonly gutterGap: string;
  /** The label of a collapsed run; receives the hidden line count. */
  readonly collapsedLabel: (hidden: number, locale?: string) => string;
  /** The button under a capped view; receives the hidden row count. */
  readonly moreLabel: (hidden: number, locale?: string) => string;
}

export const diffString = defineStrings("diffView", {
  en: {
    unchanged: "... {count} unchanged lines",
    moreRow: "... {count} more row",
    moreRows: "... {count} more rows",
    empty: "No changes",
    renamed: "renamed",
    copied: "copied",
    newFile: "new file",
    deleted: "deleted",
    binary: "binary",
    mode: "mode {modes}",
    noNewline: "no newline at end",
  },
  de: {
    unchanged: "... {count} unveränderte Zeilen",
    moreRow: "... {count} weitere Zeile",
    moreRows: "... {count} weitere Zeilen",
    empty: "Keine Änderungen",
    renamed: "umbenannt",
    copied: "kopiert",
    newFile: "neue Datei",
    deleted: "gelöscht",
    binary: "binär",
    mode: "Modus {modes}",
    noNewline: "kein Zeilenumbruch am Ende",
  },
  ja: {
    unchanged: "... 変更のない{count}行",
    moreRow: "... 他{count}行",
    moreRows: "... 他{count}行",
    empty: "変更はありません",
    renamed: "名前変更",
    copied: "コピー",
    newFile: "新規ファイル",
    deleted: "削除",
    binary: "バイナリ",
    mode: "モード {modes}",
    noNewline: "末尾に改行なし",
  },
  he: {
    unchanged: "... {count} שורות ללא שינוי",
    moreRow: "... עוד שורה {count}",
    moreRows: "... עוד {count} שורות",
    empty: "אין שינויים",
    renamed: "שם שונה",
    copied: "הועתק",
    newFile: "קובץ חדש",
    deleted: "נמחק",
    binary: "בינארי",
    mode: "מצב {modes}",
    noNewline: "אין שורה חדשה בסוף",
  },
});

export const DIFF_VIEW_CLASSES: DiffViewClasses = Object.freeze({
  root: "flex flex-col w-full min-w-0 bg-card rounded-lg px-2 py-1",
  file: "text-foreground font-bold",
  hunk: "text-muted-foreground",
  line: "flex flex-row",
  side: "flex flex-row flex-1 min-w-0 pe-1",
  lineAdded: "bg-success/6",
  lineRemoved: "bg-destructive/6",
  sideEmpty: "bg-muted",
  gutter: "shrink-0 font-mono text-muted-foreground text-right",
  marker: "shrink-0 font-mono text-muted-foreground",
  markerAdded: "shrink-0 font-mono text-success font-bold",
  markerRemoved: "shrink-0 font-mono text-destructive font-bold",
  wordAdded: "bg-success/20",
  wordRemoved: "bg-destructive/20",
  noNewline: "text-muted-foreground italic",
  code: "grow min-w-0",
  codeClipped: "whitespace-pre overflow-hidden text-ellipsis",
  codeWrapped: "whitespace-pre-wrap break-words",
  token: "font-mono",
  collapsed:
    "text-muted-foreground italic data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground",
  more: "text-muted-foreground italic data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground data-[hovered]:bg-hover data-[hovered]:text-foreground",
  empty: "text-muted-foreground italic",
  tokens: CODE_BLOCK_CLASSES.tokens,
});

export const DIFF_VIEW_DEFAULTS: DiffViewDefaults = Object.freeze({
  mode: "unified",
  splitMinWidth: 80,
  context: 3,
  lineNumbers: true,
  wrap: false,
  fileHeaders: true,
  maxRows: 500,
  parseBudget: 1000,
  gutterGap: " ",
  collapsedLabel: (hidden: number, locale = "en") =>
    diffString(locale, "unchanged").replace("{count}", String(hidden)),
  moreLabel: (hidden: number, locale = "en") =>
    diffString(locale, hidden === 1 ? "moreRow" : "moreRows").replace("{count}", String(hidden)),
});
