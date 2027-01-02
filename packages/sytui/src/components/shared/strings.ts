import type { DateSegmentType } from "react-stately/useDateFieldState";

/** The words the built-in components show or announce, by component. */
export interface SytuiStringTables {
  calendar: "previous" | "next";
  chip: "remove";
  resizablePanes: "handle";
  sidebar: "label" | "toggle";
  comboBox: "showSuggestions";
  datePicker: "calendar";
  dateRangePicker: "startDate" | "endDate";
  dateSegment: DateSegmentType | "empty" | "increase" | "decrease";
  dragAndDrop:
    | "start"
    | "startKeyboard"
    | "before"
    | "after"
    | "on"
    | "root"
    | "dropHere"
    | "drag"
    | "dropped"
    | "cancelled"
    | "items";
  gridList: "select";
  searchField: "clear";
  select: "placeholder" | "valueMissing";
  spinner: "loading";
  codeBlock: "copy" | "copied" | "sent" | "failed" | "moreLine" | "moreLines";
  commandPalette: "placeholder" | "title" | "empty" | "loading" | "failed" | "hints";
  diffView:
    | "unchanged"
    | "moreRow"
    | "moreRows"
    | "empty"
    | "renamed"
    | "copied"
    | "newFile"
    | "deleted"
    | "binary"
    | "mode"
    | "noNewline";
  errorBoundary: "failed" | "retry";
  image: "name" | "loading" | "pending" | "error" | "failed";
  markdown: "noRoom" | "tooLong";
  numberField: "increase" | "decrease";
  pagination: "label" | "previous" | "next" | "page";
  terminalSurface: "loading" | "failed" | "exited" | "unsupported" | "closed";
  table: "select" | "selectAll";
  tagGroup: "remove";
  toast: "label" | "more";
  tree: "expand" | "collapse";
  validation: "valueMissing";
}

/** The words of one language; what is absent stays as it was. */
export type SytuiStrings = {
  readonly [Component in keyof SytuiStringTables]?: Readonly<
    Partial<Record<SytuiStringTables[Component], string>>
  >;
};

const added = new Map<string, SytuiStrings[]>();

/**
 * Gives the built-in components words in `tag` ("fr", or "de-CH" for one region), replacing or
 * adding to what they ship with. Call it before the components render.
 */
export function defineLocale(tag: string, strings: SytuiStrings): void {
  const canonical = Intl.getCanonicalLocales(tag)[0] ?? tag;
  added.set(canonical, [strings, ...(added.get(canonical) ?? [])]);
}

/** `de-Latn-CH` is looked up as written, then without its parts, ending in the bare language. */
function candidates(locale: string): string[] {
  const parts = locale.replaceAll("_", "-").split("-");
  const language = parts[0]?.toLowerCase() ?? "en";
  const region = parts.slice(1).find((part) => part.length === 2 || /^\d{3}$/u.test(part));
  const script = parts.slice(1).find((part) => part.length === 4);
  // `iw` is the legacy tag of Hebrew.
  const base = language === "iw" ? "he" : language;
  return [
    ...(script !== undefined && region !== undefined ? [`${base}-${script}-${region}`] : []),
    ...(region === undefined ? [] : [`${base}-${region.toUpperCase()}`]),
    ...(script === undefined ? [] : [`${base}-${script}`]),
    base,
  ];
}

/** Looks a component's strings up by a BCP 47 tag, falling back to English. */
export function defineStrings<Component extends keyof SytuiStringTables>(
  component: Component,
  table: { readonly en: Readonly<Record<SytuiStringTables[Component], string>> } & Readonly<
    Record<string, Readonly<Record<SytuiStringTables[Component], string>>>
  >,
): (locale: string, key: SytuiStringTables[Component]) => string {
  return (locale, key) => {
    for (const tag of candidates(locale)) {
      for (const strings of added.get(tag) ?? []) {
        const words: Readonly<Partial<Record<string, string>>> | undefined = strings[component];
        const word = words?.[key];
        if (word !== undefined) return word;
      }
      const own = Object.hasOwn(table, tag) ? table[tag]?.[key] : undefined;
      if (own !== undefined) return own;
    }
    return table.en[key];
  };
}
