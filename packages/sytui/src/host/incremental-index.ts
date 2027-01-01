import { patchStep, type Entries } from "../runtime/array-patch.ts";

/**
 * A `Map` index of an immutable array, derived from the index of the array it replaces at the cost
 * of the changed records. The previous map is edited in place and moves to the new array. Keys
 * follow `Array.prototype.find` order when `firstWins`, else `Map.set` order.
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

/** Finds the records of an immutable array by their key. */
export interface PositionIndex<Item, Key> extends Iterable<readonly [Key, Item]> {
  readonly size: number;
  get(key: Key): Item | undefined;
  has(key: Key): boolean;
}

type ReadEntry<Items, Item> = (items: Items, position: number) => Item | undefined;

class Positions<Items, Item, Key> implements PositionIndex<Item, Key> {
  readonly items: Items;
  readonly at: Map<Key, number>;
  /** No key repeats, so removing a record removes exactly its entry. */
  readonly unique: boolean;
  readonly #read: ReadEntry<Items, Item>;

  constructor(items: Items, at: Map<Key, number>, unique: boolean, read: ReadEntry<Items, Item>) {
    this.#read = read;
    this.items = items;
    this.at = at;
    this.unique = unique;
  }

  get size(): number {
    return this.at.size;
  }

  get(key: Key): Item | undefined {
    const position = this.at.get(key);
    return position === undefined ? undefined : this.#read(this.items, position);
  }

  has(key: Key): boolean {
    return this.at.has(key);
  }

  *[Symbol.iterator](): Iterator<readonly [Key, Item]> {
    for (const [key, position] of this.at) {
      const item = this.#read(this.items, position);
      if (item !== undefined) yield [key, item];
    }
  }
}

/**
 * An [`incrementalIndex`] that holds where each record stands instead of the record: records that
 * keep their key and their place, as those a scroll moves do, cost nothing. `read` gives the
 * record at a position; records it gives as the same object count as the same.
 */
export function positionIndex<Items extends Entries<unknown>, Item extends object, Key>(
  read: ReadEntry<Items, Item>,
  keyOf: (item: Item) => Key,
  firstWins: boolean,
): (items: Items) => PositionIndex<Item, Key> {
  const built = new WeakMap<Items, Positions<Items, Item, Key>>();
  let held: Positions<Items, Item, Key> | undefined;

  const scratch = (items: Items): Positions<Items, Item, Key> => {
    const at = new Map<Key, number>();
    let unique = true;
    for (let position = 0; position < items.length; position += 1) {
      const item = read(items, position);
      if (item === undefined) continue;
      const key = keyOf(item);
      if (at.has(key)) {
        unique = false;
        if (firstWins) continue;
      }
      at.set(key, position);
    }
    return new Positions(items, at, unique, read);
  };

  /** Puts the records of `items` at `added` in place of those of `from` at `removed`. */
  const exchange = (
    from: Positions<Items, Item, Key>,
    items: Items,
    removed: Iterable<number>,
    added: Iterable<number>,
  ): Positions<Items, Item, Key> => {
    // From here the previous array's map is edited: it no longer indexes that array.
    built.delete(from.items);
    const { at } = from;
    for (const position of removed) {
      const gone = read(from.items, position);
      if (gone !== undefined) at.delete(keyOf(gone));
    }
    for (const position of added) {
      const item = read(items, position);
      if (item === undefined) continue;
      const key = keyOf(item);
      // A key that is already indexed repeats: only a fresh index orders the records.
      if (at.has(key)) return scratch(items);
      at.set(key, position);
    }
    return new Positions(items, at, true, read);
  };

  const derive = (from: Positions<Items, Item, Key>, items: Items): Positions<Items, Item, Key> => {
    if (!from.unique) return scratch(items);
    const before = from.items;
    const patch = patchStep(items);
    if (patch?.base === before && before.length === items.length) {
      return exchange(from, items, patch.changed, patch.changed);
    }
    const shared = Math.min(before.length, items.length);
    let head = 0;
    while (head < shared && read(before, head) === read(items, head)) head += 1;
    let tail = 0;
    while (
      tail < shared - head &&
      read(before, before.length - 1 - tail) === read(items, items.length - 1 - tail)
    ) {
      tail += 1;
    }
    const removed = before.length - head - tail;
    const added = items.length - head - tail;
    // Past half of the records the edit costs more than a fresh index.
    if ((removed + added) * 2 > items.length + before.length) return scratch(items);
    const next = exchange(from, items, range(head, head + removed), range(head, head + added));
    if (removed !== added && next.unique) {
      for (let position = head + added; position < items.length; position += 1) {
        const item = read(items, position);
        if (item !== undefined) next.at.set(keyOf(item), position);
      }
    }
    return next;
  };

  return (items) => {
    const known = built.get(items);
    if (known !== undefined) return known;
    const next = held === undefined ? scratch(items) : derive(held, items);
    held = next;
    built.set(items, next);
    return next;
  };
}

function* range(from: number, to: number): Iterable<number> {
  for (let position = from; position < to; position += 1) yield position;
}
