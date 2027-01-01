/** Entries by their position: an array, or a list that builds an entry when it is read. */
export interface Entries<Entry> {
  readonly length: number;
  at(position: number): Entry | undefined;
}

/**
 * Where an immutable array differs from the array it was patched from.
 *
 * A producer that builds `next` by replacing, removing or adding a few entries of `base` records
 * their positions. A consumer that already holds a result for `base` then derives the result for
 * `next` from those positions alone, instead of walking every entry.
 */
export interface ArrayPatch {
  readonly base: Entries<unknown>;
  /** The positions of `next` whose entries are replaced or added, other than the translated runs. */
  readonly changed: readonly number[];
  /** The positions of `base` whose entries are replaced or removed: `changed` itself if none went or came. */
  readonly gone: readonly number[];
  readonly shifts: readonly PositionShift[];
}

/**
 * `count` consecutive entries from position `start` that are their base's entries moved whole by
 * an offset: nothing about them but their position differs, so a consumer that reads nothing of
 * an entry's position has nothing to redo for them.
 */
export interface PositionShift {
  readonly start: number;
  readonly count: number;
  readonly columns: number;
  readonly rows: number;
}

const PATCHES = new WeakMap<Entries<unknown>, ArrayPatch>();
/** How many chained patches are followed when the consumer skipped an intermediate array. */
const MAX_CHAIN = 8;
/** Most differing records a comparison reports before the arrays count as unrelated. */
const MAX_SCANNED = 1024;

/**
 * Notes that `next` is `base` with the entries at `changed` replaced and those of `shifts` moved.
 * The shifted positions are not repeated in `changed`. Where entries came or went, `gone` names
 * those `base` had instead; `changed` and `shifts` are positions in `next`.
 */
export function recordArrayPatch(
  next: Entries<unknown>,
  base: Entries<unknown>,
  changed: readonly number[],
  shifts: readonly PositionShift[] = [],
  gone = changed,
): void {
  PATCHES.set(next, { base, changed, gone, shifts });
  // Each patch holds its base, so without a cut every array ever patched stays alive.
  let oldest: Entries<unknown> | undefined = base;
  for (let step = 1; step < MAX_CHAIN && oldest !== undefined; step += 1) {
    oldest = PATCHES.get(oldest)?.base;
  }
  if (oldest !== undefined) PATCHES.delete(oldest);
}

/**
 * The positions at which `next` differs from `base` when it holds the same records but for at
 * most `MAX_SCANNED` of them: found from the recorded patch chain when there is one, else by
 * comparing the two arrays record by record. `undefined` when they differ in more, or in length.
 * The positions are sorted and unique.
 */
export function patchedPositions(
  next: Entries<unknown>,
  base: Entries<unknown>,
): readonly number[] | undefined {
  if (next === base) return [];
  if (next.length !== base.length) return undefined;
  const recorded = recordedPositions(next, base);
  if (recorded !== undefined) return recorded;
  return Array.isArray(next) && Array.isArray(base)
    ? differingItems(next, base)
    : differingEntries(next, base);
}

/** As `differingEntries`: reading arrays by index is many times faster than through `at`. */
function differingItems(
  next: readonly unknown[],
  base: readonly unknown[],
): readonly number[] | undefined {
  const found: number[] = [];
  for (let position = 0; position < next.length; position += 1) {
    if (next[position] === base[position]) continue;
    if (found.length >= MAX_SCANNED) return undefined;
    found.push(position);
  }
  return found;
}

function differingEntries(
  next: Entries<unknown>,
  base: Entries<unknown>,
): readonly number[] | undefined {
  const found: number[] = [];
  for (let position = 0; position < next.length; position += 1) {
    if (next.at(position) === base.at(position)) continue;
    if (found.length >= MAX_SCANNED) return undefined;
    found.push(position);
  }
  return found;
}

function recordedPositions(
  next: Entries<unknown>,
  base: Entries<unknown>,
): readonly number[] | undefined {
  let merged: number[] | undefined;
  let current = next;
  for (let step = 0; step < MAX_CHAIN; step += 1) {
    const patch = PATCHES.get(current);
    if (patch === undefined || patch.gone !== patch.changed) return undefined;
    merged ??= [];
    for (const position of patch.changed) merged.push(position);
    for (const { start, count } of patch.shifts) {
      for (let position = start; position < start + count; position += 1) merged.push(position);
    }
    if (patch.base === base) return [...new Set(merged)].toSorted((a, b) => a - b);
    current = patch.base;
  }
  return undefined;
}

/**
 * The positions at which `next` differs from `base` other than by whole-entry moves, found like
 * `patchedPositions`; a pair without a recorded chain counts every differing position.
 */
export function rewrittenPositions(
  next: Entries<unknown>,
  base: Entries<unknown>,
): readonly number[] | undefined {
  if (next === base) return [];
  if (next.length !== base.length) return undefined;
  let merged: number[] | undefined;
  let current = next;
  for (let step = 0; step < MAX_CHAIN; step += 1) {
    const patch = PATCHES.get(current);
    if (patch === undefined || patch.gone !== patch.changed) return patchedPositions(next, base);
    merged ??= [];
    for (const position of patch.changed) merged.push(position);
    if (patch.base === base) return [...new Set(merged)].toSorted((a, b) => a - b);
    current = patch.base;
  }
  return patchedPositions(next, base);
}

/** The runs `next` moved whole from `base`, when `next` was patched from exactly `base`. */
export function patchShifts(
  next: Entries<unknown>,
  base: Entries<unknown>,
): readonly PositionShift[] | undefined {
  const patch = PATCHES.get(next);
  return patch?.base === base ? patch.shifts : undefined;
}

/** The array `next` was patched from and the positions it replaced, one step back. */
export function patchStep(next: Entries<unknown>): ArrayPatch | undefined {
  return PATCHES.get(next);
}
