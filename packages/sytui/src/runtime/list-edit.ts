import { patchStep, recordArrayPatch, type ArrayPatch, type Entries } from "./array-patch.ts";

/**
 * How one immutable list came from another: the entries outside `gone` (positions in the earlier
 * list) and outside `fresh` (positions in the later one) are the same in both, in the same order.
 * An entry replaced where it stood is in both. Positions are sorted and unique.
 */
export interface ListEdit {
  readonly gone: readonly number[];
  readonly fresh: readonly number[];
}

/** Entries both lists hold in a row: `count` from `base` in the earlier, from `next` in the later. */
interface KeptRun {
  readonly base: number;
  readonly next: number;
  readonly count: number;
}

/** The most entries an edit names before deriving from scratch costs less. */
export const MAX_EDITED = 1024;
/** How far a comparison looks past a difference for the place where the lists agree again. */
const MAX_SKIPPED = 64;
/** How many recorded steps are followed when a consumer skipped some of them. */
const MAX_STEPS = 8;

const SAME: ListEdit = Object.freeze({ gone: Object.freeze([]), fresh: Object.freeze([]) });

export const isSame = ({ gone, fresh }: ListEdit): boolean => gone.length + fresh.length === 0;

/** Whether an edit replaces entries where they stand, and none comes or goes. */
export const isInPlace = ({ gone, fresh }: ListEdit): boolean =>
  gone.length === fresh.length && gone.every((position, at) => position === fresh[at]);

/** What a producer does to a list: positions are those before it, and `added` go to the end. */
export interface ListRevision<Entry> {
  readonly replaced: ReadonlyMap<number, Entry>;
  /** Sorted, and none of them is replaced. */
  readonly removed: readonly number[];
  readonly added: readonly Entry[];
}

/** The edit `revision` makes of a list of `length` entries, and the entries it puts in, in order. */
export function revisionEdit<Entry>(
  length: number,
  { replaced, removed, added }: ListRevision<Entry>,
): { readonly edit: ListEdit; readonly entries: readonly Entry[] } {
  const ordered = [...replaced].toSorted(([a], [b]) => a - b);
  const positions = ordered.map(([position]) => position);
  const end = length - removed.length;
  return {
    edit: {
      gone: removed.length === 0 ? positions : merged(positions, removed),
      fresh: [...carried(positions, removed, []), ...added.map((_, at) => end + at)],
    },
    entries: [...ordered.map(([, entry]) => entry), ...added],
  };
}

/**
 * The edit that leads from `base` to `next`: as their producer recorded it, else found by comparing
 * the lists entry by entry. With `ignoreMoves`, an entry a recorded step only moved whole counts as
 * the same. `undefined` when a comparison finds that the lists differ in half of their entries, or in
 * more than `MAX_EDITED`.
 */
export function listEdit(
  next: Entries<unknown>,
  base: Entries<unknown>,
  ignoreMoves = false,
): ListEdit | undefined {
  if (next === base) return SAME;
  return recordedEdit(next, base, ignoreMoves) ?? comparedEdit(itemsOf(next), itemsOf(base));
}

const itemsOf = (list: Entries<unknown>): readonly unknown[] =>
  Array.isArray(list)
    ? list
    : Array.from({ length: list.length }, (_, position) => list.at(position));

export function recordedEdit(
  next: Entries<unknown>,
  base: Entries<unknown>,
  ignoreMoves: boolean,
): ListEdit | undefined {
  let edit = SAME;
  let current = next;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const patch = patchStep(current);
    if (patch === undefined) return undefined;
    edit = composed(stepEdit(patch, ignoreMoves), edit);
    if (patch.base === base) return edit;
    current = patch.base;
  }
  return undefined;
}

function stepEdit({ gone, changed, shifts }: ArrayPatch, ignoreMoves: boolean): ListEdit {
  if (ignoreMoves || shifts.length === 0) return { gone, fresh: changed };
  const fresh = new Set(changed);
  const moved = shifts
    .flatMap(({ start, count }) => Array.from({ length: count }, (_, at) => start + at))
    .filter((position) => !fresh.has(position));
  return { gone: merged(gone, carried(moved, changed, gone)), fresh: merged(changed, moved) };
}

/** Leads where `first` and then `second` do. */
function composed(first: ListEdit, second: ListEdit): ListEdit {
  if (second === SAME) return first;
  const fresh = new Set(first.fresh);
  const lost = new Set(second.gone);
  const gone = second.gone.filter((position) => !fresh.has(position));
  const stays = first.fresh.filter((position) => !lost.has(position));
  return {
    gone: merged(first.gone, carried(gone, first.fresh, first.gone)),
    fresh: merged(second.fresh, carried(stays, second.gone, second.fresh)),
  };
}

/** Two sorted position lists as one, without repeats. */
export function merged(left: readonly number[], right: readonly number[]): readonly number[] {
  if (left.length === 0) return right;
  if (right.length === 0) return left;
  const all: number[] = [];
  let [a, b] = [0, 0];
  while (a < left.length || b < right.length) {
    const position = Math.min(left[a] ?? Infinity, right[b] ?? Infinity);
    all.push(position);
    if (left[a] === position) a += 1;
    if (right[b] === position) b += 1;
  }
  return all;
}

/**
 * Where the entries at `positions` of one list, all of them in both, sit in the other one. `here`
 * are the positions only the first list has, `there` those only the other has; all are sorted.
 */
export function carried(
  positions: readonly number[],
  here: readonly number[],
  there: readonly number[],
): readonly number[] {
  let [before, ahead] = [0, 0];
  return positions.map((position) => {
    while ((here[before] ?? position) < position) before += 1;
    let at = position - before + ahead;
    while ((there[ahead] ?? Infinity) <= at) {
      ahead += 1;
      at += 1;
    }
    return at;
  });
}

export function comparedEdit(
  next: readonly unknown[],
  base: readonly unknown[],
): ListEdit | undefined {
  let [nextEnd, baseEnd] = [next.length, base.length];
  while (nextEnd > 0 && baseEnd > 0 && next[nextEnd - 1] === base[baseEnd - 1]) {
    nextEnd -= 1;
    baseEnd -= 1;
  }
  const gone: number[] = [];
  const fresh: number[] = [];
  let [from, to] = [0, 0];
  const differ = (inBase: number, inNext: number): void => {
    for (let at = 0; at < inBase; at += 1) gone.push(from + at);
    for (let at = 0; at < inNext; at += 1) fresh.push(to + at);
    from += inBase;
    to += inNext;
  };
  while (from < baseEnd && to < nextEnd) {
    if (base[from] === next[to]) {
      from += 1;
      to += 1;
      continue;
    }
    const skip = agreement(next, base, [to, nextEnd], [from, baseEnd]);
    if (skip === undefined) break;
    differ(skip.base, skip.next);
    if (gone.length + fresh.length > 2 * MAX_EDITED) return undefined;
  }
  const named = gone.length + fresh.length + baseEnd - from + nextEnd - to;
  if (named > 2 * MAX_EDITED || named * 2 > next.length + base.length) return undefined;
  differ(baseEnd - from, nextEnd - to);
  return { gone, fresh };
}

/** How many entries to leave out of each list until both go on with the same one. */
function agreement(
  next: readonly unknown[],
  base: readonly unknown[],
  [to, nextEnd]: readonly [number, number],
  [from, baseEnd]: readonly [number, number],
): { readonly next: number; readonly base: number } | undefined {
  for (let by = 1; by <= MAX_SKIPPED; by += 1) {
    const inNext = to + by < nextEnd;
    const inBase = from + by < baseEnd;
    if (inNext && inBase && next[to + by] === base[from + by]) return { next: by, base: by };
    if (inNext && next[to + by] === base[from]) return { next: by, base: 0 };
    if (inBase && next[to] === base[from + by]) return { next: 0, base: by };
  }
  return undefined;
}

/** The keys of the entries an edit took out of a list, by what the later list holds under them. */
export interface Departures<Key> {
  /** It holds none. */
  readonly gone: readonly Key[];
  /** It holds one that is not the same. */
  readonly changed: readonly Key[];
}

/** `find` looks a key up in the later list; `same` says whether what reads an entry reads no change. */
export function departures<Entry, Key>(
  base: Entries<Entry>,
  edit: ListEdit,
  keyOf: (entry: Entry) => Key,
  find: (key: Key) => Entry | undefined,
  same: (before: Entry, after: Entry) => boolean,
): Departures<Key> {
  const gone: Key[] = [];
  const changed: Key[] = [];
  for (const position of edit.gone) {
    const before = base.at(position);
    if (before === undefined) continue;
    const key = keyOf(before);
    const after = find(key);
    if (after === undefined) gone.push(key);
    else if (!same(before, after)) changed.push(key);
  }
  return { gone, changed };
}

/** `edit` that also replaces the entries at the sorted `positions` of the later list. */
export function alsoReplacing(edit: ListEdit, positions: readonly number[]): ListEdit {
  const edited = new Set(edit.fresh);
  const others = positions.filter((position) => !edited.has(position));
  return others.length === 0
    ? edit
    : {
        gone: merged(edit.gone, carried(others, edit.fresh, edit.gone)),
        fresh: merged(edit.fresh, others),
      };
}

/** The runs of entries an edit keeps, in order; `length` is that of the later list. */
export function* keptRuns({ gone, fresh }: ListEdit, length: number): Generator<KeptRun> {
  let [base, next, lost, added] = [0, 0, 0, 0];
  for (;;) {
    while (gone[lost] === base) [lost, base] = [lost + 1, base + 1];
    while (fresh[added] === next) [added, next] = [added + 1, next + 1];
    if (next >= length) return;
    const count = Math.min((gone[lost] ?? Infinity) - base, (fresh[added] ?? length) - next);
    yield { base, next, count };
    base += count;
    next += count;
  }
}

/** The list an edit makes of `base`, with `entries` at its fresh positions. */
export function editedList<Entry>(
  base: readonly Entry[],
  edit: ListEdit,
  entries: readonly Entry[],
): Entry[] {
  // Spreading a frozen array copies it whole; a slice of one is read entry by entry.
  const all = [...base];
  if (isInPlace(edit)) {
    for (const [at, position] of edit.fresh.entries()) {
      const entry = entries[at];
      if (entry !== undefined) all[position] = entry;
    }
    return all;
  }
  const parts: (readonly Entry[])[] = [];
  let [taken, length] = [0, 0];
  for (const { base: from, next, count } of keptRuns(
    edit,
    base.length - edit.gone.length + entries.length,
  )) {
    const before = taken + next - length;
    parts.push(entries.slice(taken, before), all.slice(from, from + count));
    [taken, length] = [before, next + count];
  }
  parts.push(entries.slice(taken));
  const none: Entry[] = [];
  return none.concat(...parts);
}

/** Whether two lists hold the same entries in the same order. */
export function sameEntries(left: readonly unknown[], right: readonly unknown[]): boolean {
  if (left.length !== right.length) return false;
  for (let at = 0; at < left.length; at += 1) {
    if (left[at] !== right[at]) return false;
  }
  return true;
}

/**
 * `editedList` as an immutable array recorded as a patch of `base`, or `base` itself when every
 * entry the edit replaces is the one that stood there.
 */
export function patchedArray<Entry>(
  base: readonly Entry[],
  edit: ListEdit,
  entries: readonly Entry[],
): readonly Entry[] {
  const inPlace = isInPlace(edit);
  if (inPlace && entries.every((entry, at) => entry === base[edit.fresh[at] ?? -1])) return base;
  const next = Object.freeze(editedList(base, edit, entries));
  recordArrayPatch(next, base, edit.fresh, [], inPlace ? edit.fresh : edit.gone);
  return next;
}
