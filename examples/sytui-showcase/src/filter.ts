/** What the filter reads of a page: its name. */
export interface Named {
  readonly name: string;
}

/** Whether `query` is a subsequence of `text`. */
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
function rank(doc: Named, query: string): number | null {
  const name = doc.name.toLowerCase();
  const words = (doc.name.match(/[A-Z][a-z0-9]*|[a-z0-9]+/gu) ?? [doc.name]).map((word) =>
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
    // A four-letter name such as Tabs is nearly spelled by its edges, so they name it outright.
    return name.length === 4 ? -1 : 1;
  }
  if (words.some((word) => word.startsWith(query))) return 2;
  if (name.includes(query) || (query.length > 1 && query === finals)) return 3;
  return subsequence(query, name) ? 4 : null;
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
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...docs];
  return docs
    .flatMap((doc) => {
      const at = rank(doc, needle);
      return at === null ? [] : [{ doc, at, part: isPart(doc, docs) }];
    })
    .toSorted((a, b) => a.at - b.at || +a.part - +b.part || a.doc.name.length - b.doc.name.length)
    .map(({ doc }) => doc);
}
