import { FIELD_SIZE_CLASS_NAMES, fieldSurface } from "../shared/field-surface.ts";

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
  readonly failedLabel: (source: string) => string;
  /** Key hints under the results; empty hides the line. */
  readonly hints: string;
}

export const COMMAND_PALETTE_CLASSES: CommandPaletteClasses = Object.freeze({
  modal:
    "flex flex-col w-[64ch] max-w-full border border-border rounded-lg bg-card text-foreground",
  dialog: "flex flex-col gap-1 p-1",
  input: `w-full ${fieldSurface("focused")} ${FIELD_SIZE_CLASS_NAMES.md}`,
  list: "flex flex-col max-h-48 overflow-y-auto",
  item: "flex flex-row gap-1 px-2 rounded-md text-foreground data-[hovered]:bg-muted data-[focus-visible]:bg-accent data-[focus-visible]:text-accent-foreground data-[disabled]:text-muted-foreground",
  header: "text-muted-foreground px-2 pt-1",
  label: "flex flex-row flex-1",
  match: "text-primary font-bold underline",
  description: "text-muted-foreground",
  owner: "text-muted-foreground italic",
  shortcut: "rounded-md bg-muted px-2 text-muted-foreground",
  empty: "text-muted-foreground px-2",
  status: "text-muted-foreground italic px-2",
  hints: "text-muted-foreground px-2",
});

export const COMMAND_PALETTE_DEFAULTS: CommandPaletteDefaults = Object.freeze({
  placeholder: "Type a command",
  title: "Command palette",
  maxResults: 100,
  closeOnAction: true,
  isDismissable: true,
  emptyLabel: "No matching commands",
  loadingLabel: "Loading\u2026",
  failedLabel: (source: string) => `${source} could not load`,
  hints: "\u2191\u2193 move  Enter run  Esc close",
});
