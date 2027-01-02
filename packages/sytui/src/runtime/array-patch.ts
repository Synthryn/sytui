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

/** The runs `next` moved whole from `base`, when `next` was patched from exactly `base`. */
export function patchShifts(
  next: Entries<unknown>,
  base: Entries<unknown>,
): readonly PositionShift[] | undefined {
  const patch = PATCHES.get(next);
  return patch?.base === base ? patch.shifts : undefined;
}

/** What `find` knows of `list`, or else of the nearest list it came from by patches. */
export function nearest<Found>(
  list: Entries<unknown>,
  find: (list: Entries<unknown>) => Found | undefined,
): Found | undefined {
  for (let at: Entries<unknown> | undefined = list; at !== undefined; at = PATCHES.get(at)?.base) {
    const found = find(at);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The array `next` was patched from and the positions it replaced, one step back. */
export function patchStep(next: Entries<unknown>): ArrayPatch | undefined {
  return PATCHES.get(next);
}
