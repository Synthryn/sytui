import type { Key, Node } from "react-stately";

/** `aria-posinset` and `aria-setsize` of one item. */
export interface ItemPosition {
  readonly "aria-posinset": number;
  readonly "aria-setsize": number;
}

interface PositionedCollection extends Iterable<Node<unknown>> {
  readonly getChildren?: ((key: Key) => Iterable<Node<unknown>>) | undefined;
}

const POSITIONS = new WeakMap<object, ReadonlyMap<Key, ItemPosition>>();

/**
 * Where item `key` stands among the items of its section, or among those outside any section.
 * Counted from the collection, so the rows a windowed list has not mounted count too.
 */
export function itemPosition(collection: PositionedCollection, key: Key): ItemPosition | undefined {
  let positions = POSITIONS.get(collection);
  if (positions === undefined) {
    const counted = new Map<Key, ItemPosition>();
    const count = (keys: readonly Key[]): void => {
      keys.forEach((item, at) =>
        counted.set(item, { "aria-posinset": at + 1, "aria-setsize": keys.length }),
      );
    };
    const loose: Key[] = [];
    for (const node of collection) {
      if (node.type === "item") loose.push(node.key);
      else if (node.type === "section") {
        const items: Key[] = [];
        for (const child of collection.getChildren?.(node.key) ?? []) {
          if (child.type === "item") items.push(child.key);
        }
        count(items);
      }
    }
    count(loose);
    POSITIONS.set(collection, (positions = counted));
  }
  return positions.get(key);
}
