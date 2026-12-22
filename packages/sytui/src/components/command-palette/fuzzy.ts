/** A fuzzy match: higher scores rank first; `positions` are the matched UTF-16 offsets of the text. */
export interface FuzzyMatch {
  readonly score: number;
  readonly positions: readonly number[];
}

const BOUNDARY = /[\s\-_./:\\]/;

function isBoundary(text: string, at: number): boolean {
  if (at === 0) return true;
  const before = text.charAt(at - 1);
  const char = text.charAt(at);
  return BOUNDARY.test(before) || (before === before.toLowerCase() && char !== char.toLowerCase());
}

/**
 * Matches `query` as a case-insensitive subsequence of `text`: every query character appears in
 * order, not necessarily next to each other. A forward scan finds where the match ends and a
 * backward scan from there finds the tightest start, so the match is compact. Consecutive
 * characters, word starts and a match at the start of the text score higher. Returns null when
 * `query` is not a subsequence; an empty query matches everything with score 0.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  if (query === "") return { score: 0, positions: [] };
  const needle = query.toLowerCase();
  const hay = text.toLowerCase();
  if (needle.length > hay.length) return null;
  let at = 0;
  for (const char of needle) {
    at = hay.indexOf(char, at);
    if (at < 0) return null;
    at += 1;
  }
  // Scanning forward again takes the earliest letters, favouring word starts over late repeats.
  let start = at - 1;
  for (let index = needle.length - 1; index > 0; index -= 1) {
    start = hay.lastIndexOf(needle.charAt(index), start) - 1;
  }
  start = hay.lastIndexOf(needle.charAt(0), start);
  const positions: number[] = [];
  let cursor = start;
  for (const char of needle) {
    cursor = hay.indexOf(char, cursor);
    positions.push(cursor);
    cursor += 1;
  }
  // Only "İ" changes length when lowercased; its offsets are then mapped back to `text`.
  const origin = hay.length === text.length ? null : originalOffsets(text);
  const written = origin === null ? positions : positions.map((position) => origin[position] ?? 0);
  let score = 0;
  positions.forEach((position, index) => {
    score += 1;
    if (isBoundary(text, written[index] ?? 0)) score += 8;
    if (index > 0 && positions[index - 1] === position - 1) score += 6;
  });
  const first = positions[0] ?? 0;
  const last = positions.at(-1) ?? 0;
  score -= last - first + 1 - needle.length;
  if (first === 0) score += 10;
  if (hay === needle) score += 20;
  return { score, positions: origin === null ? positions : [...new Set(written)] };
}

/** For every UTF-16 unit of `text.toLowerCase()`, the offset in `text` it came from. */
function originalOffsets(text: string): number[] {
  const offsets: number[] = [];
  let at = 0;
  for (const char of text) {
    for (let unit = char.toLowerCase().length; unit > 0; unit -= 1) offsets.push(at);
    at += char.length;
  }
  return offsets;
}
