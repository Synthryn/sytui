/**
 * Where an immutable array differs from the array it was patched from.
 *
 * A producer that builds `next` by replacing a few entries of `base` records the replaced
 * positions. A consumer that already holds a result for `base` then derives the result for `next`
 * from those positions alone, instead of walking every entry.
 */
interface ArrayPatch {
  readonly base: readonly unknown[];
  readonly changed: readonly number[];
}

const PATCHES = new WeakMap<readonly unknown[], ArrayPatch>();
/** How many chained patches are followed when the consumer skipped an intermediate array. */
const MAX_CHAIN = 8;
/** Most differing records a comparison reports before the arrays count as unrelated. */
const MAX_SCANNED = 1024;

/** Notes that `next` is `base` with the entries at `changed` replaced and no entry added or removed. */
export function recordArrayPatch(
  next: readonly unknown[],
  base: readonly unknown[],
  changed: readonly number[],
): void {
  PATCHES.set(next, { base, changed });
}

/**
 * The positions at which `next` differs from `base` when it holds the same records but for at
 * most `MAX_SCANNED` of them: found from the recorded patch chain when there is one, else by
 * comparing the two arrays record by record. `undefined` when they differ in more, or in length.
 * The positions are sorted and unique.
 */
export function patchedPositions(
  next: readonly unknown[],
  base: readonly unknown[],
): readonly number[] | undefined {
  if (next === base) return [];
  if (next.length !== base.length) return undefined;
  const recorded = recordedPositions(next, base);
  if (recorded !== undefined) return recorded;
  const found: number[] = [];
  for (let position = 0; position < next.length; position += 1) {
    if (next[position] === base[position]) continue;
    if (found.length >= MAX_SCANNED) return undefined;
    found.push(position);
  }
  return found;
}

function recordedPositions(
  next: readonly unknown[],
  base: readonly unknown[],
): readonly number[] | undefined {
  let merged: number[] | undefined;
  let current = next;
  for (let step = 0; step < MAX_CHAIN; step += 1) {
    const patch = PATCHES.get(current);
    if (patch === undefined) return undefined;
    if (merged === undefined) merged = [...patch.changed];
    else for (const position of patch.changed) merged.push(position);
    if (patch.base === base) return [...new Set(merged)].toSorted((a, b) => a - b);
    current = patch.base;
  }
  return undefined;
}

/** The array `next` was patched from and the positions it replaced, one step back. */
export function patchStep(
  next: readonly unknown[],
): Readonly<{ base: readonly unknown[]; changed: readonly number[] }> | undefined {
  return PATCHES.get(next);
}
