/** A fuzzy match: higher scores rank first; `positions` are the matched UTF-16 offsets of the text. */
export interface FuzzyMatch {
  readonly score: number;
  readonly positions: readonly number[];
}

const BOUNDARY = /[\s\-_./:\\]/;
const MARKS = /\p{M}/gu;

function isBoundary(text: string, at: number): boolean {
  if (at === 0) return true;
  const before = text.charAt(at - 1);
  const char = text.charAt(at);
  return BOUNDARY.test(before) || (before === before.toLowerCase() && char !== char.toLowerCase());
}

/** A text with case and accents removed, one entry for each code point that leaves something. */
interface Folded {
  readonly chars: readonly string[];
  /** The UTF-16 offset and length in the text that each entry came from. */
  readonly spans: readonly (readonly [number, number])[];
}

function fold(text: string): Folded {
  const chars: string[] = [];
  const spans: [number, number][] = [];
  let at = 0;
  for (const written of text) {
    for (const char of written.normalize("NFKD").replace(MARKS, "").toLowerCase()) {
      // Lowercasing "İ" leaves a combining dot behind.
      if (char === "\u0307" && written === "İ") continue;
      chars.push(char);
      spans.push([at, written.length]);
    }
    at += written.length;
  }
  return { chars, spans };
}

/** The entries `needle` matches when its first one is at `start`, or null when it does not fit. */
function alignAt(needle: readonly string[], hay: Folded, start: number): number[] | null {
  const found = [start];
  let at = start + 1;
  for (let index = 1; index < needle.length; index += 1) {
    at = hay.chars.indexOf(needle[index] ?? "", at);
    if (at < 0) return null;
    found.push(at);
    at += 1;
  }
  return found;
}

/** The latest place the first character can stand for a match that ends at `end`. */
function latestStart(needle: readonly string[], hay: Folded, end: number): number {
  let at = end;
  for (let index = needle.length - 2; index >= 0; index -= 1) {
    at = hay.chars.lastIndexOf(needle[index] ?? "", at - 1);
  }
  return at;
}

function scoreOf(found: readonly number[], hay: Folded, text: string): number {
  let score = 0;
  found.forEach((position, index) => {
    score += 1;
    if (isBoundary(text, hay.spans[position]?.[0] ?? 0)) score += 8;
    if (index > 0 && found[index - 1] === position - 1) score += 6;
  });
  const first = found[0] ?? 0;
  const last = found.at(-1) ?? 0;
  score -= last - first + 1 - found.length;
  if (first === 0) score += 10;
  if (found.length === hay.chars.length) score += 20;
  return score;
}

/**
 * Matches `query` as a subsequence of `text`, ignoring case and accents: every query character
 * appears in order, not necessarily next to each other. Of the places the first character can
 * stand, the one whose match scores highest wins. Consecutive characters, word starts and a match
 * at the start of the text score higher. Returns null when `query` is not a subsequence; an empty
 * query matches everything with score 0.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const needle = fold(query).chars;
  if (needle.length === 0) return { score: 0, positions: [] };
  const hay = fold(text);
  let best: number[] | null = null;
  let score = 0;
  for (let start = 0; start <= hay.chars.length - needle.length; start += 1) {
    if (hay.chars[start] !== needle[0]) continue;
    const first = alignAt(needle, hay, start);
    // A later start cannot fit what an earlier one did not.
    if (first === null) break;
    // Of two matches that end alike, the shorter one stands, even where a longer one scores more.
    const found = alignAt(needle, hay, latestStart(needle, hay, first.at(-1) ?? 0)) ?? first;
    const value = scoreOf(found, hay, text);
    if (best !== null && value <= score) continue;
    best = found;
    score = value;
  }
  if (best === null) return null;
  const positions = new Set<number>();
  for (const found of best) {
    const [offset, length] = hay.spans[found] ?? [0, 0];
    for (let unit = 0; unit < length; unit += 1) positions.add(offset + unit);
  }
  return { score, positions: [...positions] };
}
