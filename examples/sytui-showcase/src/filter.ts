import type { ComponentDoc } from "sytui";

/** Whether `query` is a subsequence of `text`. */
function subsequence(query: string, text: string): boolean {
  let at = 0;
  for (const letter of text) if (letter === query[at]) at += 1;
  return at === query.length;
}

/**
 * How well `query` finds `doc`, lower is better, `null` for no match: its exact initials, a name
 * prefix, the initials of its words (`tg` finds ToggleButtonGroup, `ta` TextArea) or its first and
 * last letter (`bs` finds Breadcrumbs), the start of any word, any part of the name, then its
 * letters in order.
 */
function rank(doc: ComponentDoc, query: string): number | null {
  const name = doc.name.toLowerCase();
  const words = (doc.name.match(/[A-Z][a-z0-9]*/gu) ?? [doc.name]).map((word) =>
    word.toLowerCase(),
  );
  const initials = words.map((word) => word[0]).join("");
  if (query.length > 1 && query === initials) return -1;
  if (name.startsWith(query)) return 0;
  if (subsequence(query, initials)) return 1;
  if (
    query.length > 1 &&
    query[0] === name[0] &&
    query.at(-1) === name.at(-1) &&
    subsequence(query, name)
  )
    return 1;
  if (words.some((word) => word.startsWith(query))) return 2;
  if (name.includes(query)) return 3;
  return subsequence(query, name) ? 4 : null;
}

/**
 * The docs matching `query` (blank matches all, in the given order), best match first and the
 * shorter name first among equals, so a name prefix or its initials plus Enter opens the page.
 */
export function filterDocs(docs: readonly ComponentDoc[], query: string): ComponentDoc[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...docs];
  return docs
    .flatMap((doc) => {
      const at = rank(doc, needle);
      return at === null ? [] : [{ doc, at }];
    })
    .toSorted((a, b) => a.at - b.at || a.doc.name.length - b.doc.name.length)
    .map(({ doc }) => doc);
}
