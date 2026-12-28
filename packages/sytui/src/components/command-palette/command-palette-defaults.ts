import { defineStrings } from "../shared/strings.ts";

/** The classes of every element a `CommandPalette` draws; each is replaceable through `classes`. */
export interface CommandPaletteClasses {
  /** The modal surface holding the palette. */
  readonly modal: string;
  /** The dialog column: input, results and hints. */
  readonly dialog: string;
  /** The search input. */
  readonly input: string;
  /** The list of results. */
  readonly list: string;
  /** One result row. */
  readonly item: string;
  /** A group title. */
  readonly header: string;
  /** The label of a result. */
  readonly label: string;
  /** The characters of a label the query matched. */
  readonly match: string;
  /** The description after a label. */
  readonly description: string;
  /** The owner label of a result. */
  readonly owner: string;
  /** The keybinding chip of a result. */
  readonly shortcut: string;
  /** The note shown when nothing matches. */
  readonly empty: string;
  /** The status line under the list: loading and failed sources. */
  readonly status: string;
  /** The line of key hints under the results. */
  readonly hints: string;
}

/** Every default of `CommandPalette`; a prop, when given, replaces the value of the same name. */
export interface CommandPaletteDefaults {
  readonly placeholder: string;
  /** Names the dialog for assistive tools. */
  readonly title: string;
  /** Most results drawn in all; the rest are reachable by typing more. */
  readonly maxResults: number;
  /** Close the palette after a result runs. */
  readonly closeOnAction: boolean;
  /** Press the backdrop to close. */
  readonly isDismissable: boolean;
  readonly emptyLabel: string;
  readonly loadingLabel: string;
  /** The status of a source whose items failed to load; receives the source's title or id. */
  readonly failedLabel: (source: string, locale?: string) => string;
  /** Key hints under the results; empty hides the line. */
  readonly hints: string;
}

export const COMMAND_PALETTE_CLASSES: CommandPaletteClasses = Object.freeze({
  modal:
    "flex flex-col w-[64ch] max-w-full border border-border rounded-lg bg-card text-foreground",
  dialog: "flex flex-col gap-1 p-1",
  input: "w-full",
  list: "flex flex-col max-h-48 overflow-y-auto",
  item: "flex flex-row gap-1 px-2 rounded-md text-foreground data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[focus-visible]:bg-ring data-[hovered]:data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[disabled]:text-muted-foreground",
  header: "text-muted-foreground px-2 pt-1",
  label: "flex flex-row flex-1",
  match: "font-bold underline",
  description: "text-muted-foreground",
  owner: "text-muted-foreground italic",
  shortcut: "rounded-md bg-muted px-2 text-muted-foreground",
  empty: "text-muted-foreground px-2",
  status: "text-muted-foreground italic px-2",
  hints: "text-muted-foreground px-2",
});

export const paletteString = defineStrings("commandPalette", {
  en: {
    placeholder: "Type a command",
    title: "Command palette",
    empty: "No matching commands",
    loading: "Loading\u2026",
    failed: "{source} could not load",
    hints: "\u2191\u2193 move  Enter run  Esc close",
  },
  de: {
    placeholder: "Befehl eingeben",
    title: "Befehlspalette",
    empty: "Keine passenden Befehle",
    loading: "Wird geladen\u2026",
    failed: "{source} konnte nicht geladen werden",
    hints: "\u2191\u2193 bewegen  Enter ausführen  Esc schließen",
  },
  ja: {
    placeholder: "コマンドを入力",
    title: "コマンドパレット",
    empty: "一致するコマンドがありません",
    loading: "読み込み中\u2026",
    failed: "{source}を読み込めませんでした",
    hints: "\u2191\u2193 移動  Enter 実行  Esc 閉じる",
  },
  he: {
    placeholder: "הקלד פקודה",
    title: "לוח פקודות",
    empty: "אין פקודות תואמות",
    loading: "טוען\u2026",
    failed: "טעינת {source} נכשלה",
    hints: "\u2191\u2193 תנועה  Enter הפעלה  Esc סגירה",
  },
});

export const COMMAND_PALETTE_DEFAULTS: CommandPaletteDefaults = Object.freeze({
  placeholder: paletteString("en", "placeholder"),
  title: paletteString("en", "title"),
  maxResults: 100,
  closeOnAction: true,
  isDismissable: true,
  emptyLabel: paletteString("en", "empty"),
  loadingLabel: paletteString("en", "loading"),
  failedLabel: (source: string, locale = "en") =>
    paletteString(locale, "failed").replace("{source}", () => source),
  hints: paletteString("en", "hints"),
});
