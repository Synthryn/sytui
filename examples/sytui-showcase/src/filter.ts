import type { ComponentDoc } from "sytui";

/** Whether `query` is a subsequence of `text`. */
function subsequence(query: string, text: string): boolean {
  let at = 0;
  for (const letter of text) if (letter === query[at]) at += 1;
  return at === query.length;
}

/**
 * How well `query` finds `doc`, lower is better, `null` for no match: a name prefix, the initials
 * of its words (`tg` finds ToggleButtonGroup, `ta` TextArea), the start of any word, then any
 * part of the name.
 */
function rank(doc: ComponentDoc, query: string): number | null {
  const name = doc.name.toLowerCase();
  const words = (doc.name.match(/[A-Z][a-z0-9]*/gu) ?? [doc.name]).map((word) =>
    word.toLowerCase(),
  );
  if (name.startsWith(query)) return 0;
  if (subsequence(query, words.map((word) => word[0]).join(""))) return 1;
  if (words.some((word) => word.startsWith(query))) return 2;
  return name.includes(query) ? 3 : null;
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
