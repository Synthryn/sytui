export interface Named {
  readonly name: string;
  readonly parts?: readonly Named[] | undefined;
}

function subsequence(query: string, text: string): boolean {
  let at = 0;
  for (const letter of text) if (letter === query[at]) at += 1;
  return at === query.length;
}

/**
 * How well `query` finds `doc`, lower is better, `null` for no match: its exact initials, a name
 * prefix, the initials of its words (`tg` finds ToggleButtonGroup, `ta` TextArea) or its first and
 * last letter (`bs` finds Breadcrumbs), the start of any word, any part of the name or the last
 * letters of its words (`gt` finds TagList), then its letters in order.
 */
function rankName(docName: string, query: string): number | null {
  const name = docName.toLowerCase();
  const words = (docName.match(/[A-Z][a-z0-9]*|[a-z0-9]+/gu) ?? [docName]).map((word) =>
    word.toLowerCase(),
  );
  const initials = words.map((word) => word[0]).join("");
  const finals = words.map((word) => word.at(-1)).join("");
  if (query.length > 1 && query === initials) return -1;
  if (name.startsWith(query)) return 0;
  if (subsequence(query, initials)) return 1;
  if (
    query.length > 1 &&
    query[0] === name[0] &&
    query.at(-1) === name.at(-1) &&
    subsequence(query, name)
  ) {
    // A four-letter name such as Tabs is nearly spelled by its edges, so they name it outright,
    // behind only a name whose initials they are (`cp` is ColorPicker before Chip).
    return name.length === 4 ? -0.5 : 1;
  }
  if (words.some((word) => word.startsWith(query))) return 2;
  if (name.includes(query) || (query.length > 1 && query === finals)) return 3;
  return subsequence(query, name) ? 4 : null;
}

/** What a visitor calls a component that has another name here. */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  dropdown: ["Menu", "Select"],
  accordion: ["Disclosure"],
  notification: ["Toast"],
  collapsible: ["Disclosure"],
  drawer: ["Sheet"],
  scrollarea: ["ScrollPanel"],
  contextmenu: ["Menu"],
  callout: ["Notice"],
  banner: ["Notice"],
  alert: ["Notice", "Dialog"],
  divider: ["Separator"],
  splitter: ["ResizablePanelGroup"],
  snackbar: ["Toast"],
  loader: ["Spinner"],
  chips: ["Chip"],
  pager: ["Pagination"],
  theme: ["Token editor"],
  color: ["Token editor"],
};

/** Names are written without separators, so "scroll area" and "scroll-area" are "scrollarea". */
const needleOf = (query: string): string =>
  query
    .toLowerCase()
    .replace(/[\s-]+/gu, "")
    .replace("colour", "color");

/** A match by the letters in order alone; this many better matches leave it out. */
const SCATTERED = 4;
const ENOUGH_BETTER = 4;
const scattered = (at: number): boolean => at % PART_PENALTY === SCATTERED;

/** Added to the rank of a match on a part's name, so a page that is named by the query comes first. */
const PART_PENALTY = 5;

function rank(doc: Named, query: string): number | null {
  const aliased =
    query.length > 1 &&
    Object.entries(ALIASES).some(
      ([word, names]) => word.startsWith(query) && names.includes(doc.name),
    );
  const ranks = [
    aliased ? 2 : rankName(doc.name, query),
    ...(doc.parts ?? []).map((part) => {
      const at = rankName(part.name, query);
      return at === null ? null : at + PART_PENALTY;
    }),
  ].filter((at) => at !== null);
  return ranks.length === 0 ? null : Math.min(...ranks);
}

/** Whether `doc` is a part of another component (TableBody of Table, not Tabs of Tab), which ranks behind it. */
function isPart(doc: Named, docs: readonly Named[]): boolean {
  return docs.some(
    (other) =>
      other !== doc &&
      doc.name.startsWith(other.name) &&
      /^[A-Z]/u.test(doc.name.slice(other.name.length)),
  );
}

/**
 * The docs matching `query` (blank matches all, in the given order), best match first, a whole
 * component before its parts and the shorter name first among equals, so a name prefix or its initials plus Enter opens the page.
 */
export function filterDocs<T extends Named>(docs: readonly T[], query: string): T[] {
  const needle = needleOf(query);
  if (needle === "") return [...docs];
  const found = docs.flatMap((doc) => {
    const at = rank(doc, needle);
    return at === null ? [] : [{ doc, at, part: isPart(doc, docs) }];
  });
  const enough = found.filter((match) => !scattered(match.at)).length >= ENOUGH_BETTER;
  return found
    .filter((match) => !enough || !scattered(match.at))
    .toSorted((a, b) => a.at - b.at || +a.part - +b.part || a.doc.name.length - b.doc.name.length)
    .map(({ doc }) => doc);
}
