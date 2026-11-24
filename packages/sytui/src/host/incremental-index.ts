import { patchStep } from "../runtime/array-patch.ts";

/**
 * A `Map` index of an immutable array that is derived from the index of the array it replaces.
 *
 * Commits hand in new arrays whose records are mostly the previous commit's records, so the
 * index of the new array is the previous index with the records between the shared head and the
 * shared tail swapped. The previous map moves to the new array and is edited in place: asking
 * for the previous array again derives it back the same way. Cost is the pointer comparisons of
 * the shared ends plus the changed records, not a map insert per record.
 *
 * An array recorded as a patch of the one the index holds is derived from its replaced and moved
 * positions alone, however many records moved. Keys follow `Array.prototype.find` order when `firstWins` and `Map.set` order otherwise. A
 * repeated key has no single record to delete, so an array that holds one is indexed from scratch.
 */
export type IncrementalIndex<Item, Key, Value> = (
  items: readonly Item[],
) => ReadonlyMap<Key, Value>;

interface Held<Item, Key, Value> {
  items: readonly Item[];
  map: Map<Key, Value>;
  /** No key repeats, so removing a record removes exactly its entry. */
  unique: boolean;
}

export function incrementalIndex<Item extends object, Key, Value>(
  keyOf: (item: Item) => Key,
  valueOf: (item: Item) => Value,
  firstWins: boolean,
): IncrementalIndex<Item, Key, Value> {
  const built = new WeakMap<readonly Item[], Map<Key, Value>>();
  let held: Held<Item, Key, Value> | undefined;

  const scratch = (items: readonly Item[]): Held<Item, Key, Value> => {
    const map = new Map<Key, Value>();
    let unique = true;
    for (const item of items) {
      const key = keyOf(item);
      if (map.has(key)) {
        unique = false;
        if (firstWins) continue;
      }
      map.set(key, valueOf(item));
    }
    return { items, map, unique };
  };

  /** `items` as the patch recorded for it replaced and moved the entries of `from`, or `undefined`. */
  const derivePatched = (
    from: Held<Item, Key, Value>,
    items: readonly Item[],
  ): Held<Item, Key, Value> | undefined => {
    const patch = patchStep(items);
    const before = from.items;
    if (patch?.base !== before || !from.unique || before.length !== items.length) return undefined;
    // From here the previous array's map is edited: it no longer indexes that array.
    built.delete(before);
    const map = from.map;
    for (const position of patch.changed) {
      const gone = before[position];
      if (gone !== undefined) map.delete(keyOf(gone));
    }
    // A run moves entries by their position only: each keeps its key and swaps its value.
    for (const { start, count } of patch.shifts) {
      for (let position = start; position < start + count; position += 1) {
        const item = items[position];
        if (item !== undefined) map.set(keyOf(item), valueOf(item));
      }
    }
    for (const position of patch.changed) {
      const item = items[position];
      if (item === undefined) continue;
      const key = keyOf(item);
      // A key that is already indexed repeats: only a fresh index orders the records.
      if (map.has(key)) return scratch(items);
      map.set(key, valueOf(item));
    }
    return { items, map, unique: true };
  };

  const derive = (from: Held<Item, Key, Value>, items: readonly Item[]): Held<Item, Key, Value> => {
    const patched = derivePatched(from, items);
    if (patched !== undefined) return patched;
    const before = from.items;
    const shared = Math.min(before.length, items.length);
    let head = 0;
    while (head < shared && before[head] === items[head]) head += 1;
    let tail = 0;
    while (
      tail < shared - head &&
      before[before.length - 1 - tail] === items[items.length - 1 - tail]
    ) {
      tail += 1;
    }
    const removed = before.length - head - tail;
    const added = items.length - head - tail;
    // Past half of the records the edit costs more than a fresh index.
    if (!from.unique || (removed + added) * 2 > items.length + before.length) {
      return scratch(items);
    }
    const map = from.map;
    // From here the previous array's map is edited: it no longer indexes that array.
    built.delete(before);
    for (let at = head; at < head + removed; at += 1) {
      const gone = before[at];
      if (gone !== undefined) map.delete(keyOf(gone));
    }
    for (let at = head; at < head + added; at += 1) {
      const item = items[at];
      if (item === undefined) continue;
      const key = keyOf(item);
      if (map.has(key)) {
        // A key that is already indexed repeats: only a fresh index orders the records.
        return scratch(items);
      }
      map.set(key, valueOf(item));
    }
    return { items, map, unique: true };
  };

  return (items) => {
    const known = built.get(items);
    if (known !== undefined) return known;
    const next = held === undefined ? scratch(items) : derive(held, items);
    held = next;
    built.set(items, next.map);
    return next.map;
  };
}
