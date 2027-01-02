import type { Entries } from "./array-patch.ts";
import { comparedEdit, keptRuns, listEdit, recordedEdit } from "./list-edit.ts";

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

  const derive = (from: Held<Item, Key, Value>, items: readonly Item[]): Held<Item, Key, Value> => {
    const before = from.items;
    const edit = from.unique ? listEdit(items, before) : undefined;
    if (edit === undefined) return scratch(items);
    const map = from.map;
    // From here the previous array's map is edited: it no longer indexes that array.
    built.delete(before);
    for (const position of edit.gone) {
      const gone = before[position];
      if (gone !== undefined) map.delete(keyOf(gone));
    }
    for (const position of edit.fresh) {
      const item = items[position];
      if (item === undefined) continue;
      const key = keyOf(item);
      // A key that is already indexed repeats: only a fresh index orders the records.
      if (map.has(key)) return scratch(items);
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
  positionOf(key: Key): number | undefined;
  /** Where the records stand, in no order. */
  positions(): Iterable<number>;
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

  positionOf(key: Key): number | undefined {
    return this.at.get(key);
  }

  positions(): Iterable<number> {
    return this.at.values();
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

  const readAll = (items: Items): readonly unknown[] =>
    Array.from({ length: items.length }, (_, position) => read(items, position));

  const derive = (from: Positions<Items, Item, Key>, items: Items): Positions<Items, Item, Key> => {
    const before = from.items;
    const edit = from.unique
      ? (recordedEdit(items, before, true) ?? comparedEdit(readAll(items), readAll(before)))
      : undefined;
    if (edit === undefined) return scratch(items);
    // From here the previous array's map is edited: it no longer indexes that array.
    built.delete(before);
    const { at } = from;
    for (const position of edit.gone) {
      const gone = read(before, position);
      if (gone !== undefined) at.delete(keyOf(gone));
    }
    for (const position of edit.fresh) {
      const item = read(items, position);
      if (item === undefined) continue;
      const key = keyOf(item);
      // A key that is already indexed repeats: only a fresh index orders the records.
      if (at.has(key)) return scratch(items);
      at.set(key, position);
    }
    for (const { base, next, count } of keptRuns(edit, items.length)) {
      if (base === next) continue;
      for (let position = next; position < next + count; position += 1) {
        const item = read(items, position);
        if (item !== undefined) at.set(keyOf(item), position);
      }
    }
    return new Positions(items, at, true, read);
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
