import type { DiffHunk, DiffLine } from "./diff-patch.ts";

/** Changed stretches of one line, as UTF-16 offsets. */
export type Changed = readonly (readonly [start: number, end: number])[];

const WORDS = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
/** Past this many words on either side a pair is left without marks. */
const MAX_WORDS = 400;
/** A pair sharing less than this part of its text is two different lines, not one edited line. */
const MIN_SHARED = 0.3;

type Pair = readonly [removed: DiffLine, added: DiffLine];

const paired = new WeakMap<DiffHunk, ReadonlyMap<DiffLine, Pair>>();
const marked = new WeakMap<DiffLine, Changed>();
const NONE: Changed = [];

/** The edited lines of a hunk: a run of removals against as many additions, line by line. */
function pairsOf(hunk: DiffHunk): ReadonlyMap<DiffLine, Pair> {
  let found = paired.get(hunk);
  if (found !== undefined) return found;
  const out = new Map<DiffLine, Pair>();
  const { lines } = hunk;
  for (let at = 0; at < lines.length;) {
    let add = at;
    while (lines[add]?.op === "remove") add += 1;
    let end = add;
    while (lines[end]?.op === "add") end += 1;
    if (add - at > 0 && add - at === end - add) {
      for (let k = 0; at + k < add; k += 1) {
        const left = lines[at + k];
        const right = lines[add + k];
        if (left === undefined || right === undefined) continue;
        const pair: Pair = [left, right];
        out.set(left, pair);
        out.set(right, pair);
      }
    }
    at = Math.max(end, at + 1);
  }
  found = out;
  paired.set(hunk, found);
  return found;
}

/** The changed words of one line. Only the pairs asked for are compared, each once. */
export function changedWords(hunk: DiffHunk, line: DiffLine): Changed {
  const known = marked.get(line);
  if (known !== undefined) return known;
  const pair = pairsOf(hunk).get(line);
  if (pair === undefined) return NONE;
  const [left, right] = pair;
  const found = compare(left.text, right.text);
  marked.set(left, found?.[0] ?? NONE);
  marked.set(right, found?.[1] ?? NONE);
  return marked.get(line) ?? NONE;
}

function compare(left: string, right: string): [Changed, Changed] | null {
  const a = left.match(WORDS) ?? [];
  const b = right.match(WORDS) ?? [];
  if (a.length > MAX_WORDS || b.length > MAX_WORDS) return null;
  const width = b.length + 1;
  const best = new Uint16Array((a.length + 1) * width);
  const cell = (i: number, j: number): number => best[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      best[i * width + j] =
        a[i] === b[j] ? cell(i + 1, j + 1) + 1 : Math.max(cell(i + 1, j), cell(i, j + 1));
    }
  }
  const marks: [[number, number][], [number, number][]] = [[], []];
  const mark = (side: 0 | 1, from: number, to: number): void => {
    const last = marks[side].at(-1);
    if (last !== undefined && last[1] === from) last[1] = to;
    else marks[side].push([from, to]);
  };
  let [i, j, x, y, shared] = [0, 0, 0, 0, 0];
  while (i < a.length || j < b.length) {
    const l = a[i];
    const r = b[j];
    if (l !== undefined && l === r) {
      if (l.trim() !== "") shared += l.length;
      [i, j, x, y] = [i + 1, j + 1, x + l.length, y + l.length];
    } else if (r === undefined || (l !== undefined && cell(i + 1, j) >= cell(i, j + 1))) {
      const size = l?.length ?? 0;
      mark(0, x, x + size);
      [i, x] = [i + 1, x + size];
    } else {
      mark(1, y, y + r.length);
      [j, y] = [j + 1, y + r.length];
    }
  }
  const longest = Math.max(left.trim().length, right.trim().length);
  return shared < longest * MIN_SHARED ? null : marks;
}

/** Cuts tokens at the edges of the changed stretches. */
export function cut<T extends { readonly text: string }>(
  tokens: readonly T[],
  changed: Changed,
): { readonly token: T; readonly text: string; readonly changed: boolean }[] {
  const out: { token: T; text: string; changed: boolean }[] = [];
  let at = 0;
  for (const token of tokens) {
    const end = at + token.text.length;
    const edges = [at, ...changed.flat().filter((edge) => edge > at && edge < end), end];
    for (let k = 0; k + 1 < edges.length; k += 1) {
      const from = edges[k] ?? at;
      const text = token.text.slice(from - at, (edges[k + 1] ?? end) - at);
      out.push({ token, text, changed: changed.some(([a, b]) => from >= a && from < b) });
    }
    at = end;
  }
  return out;
}
