import type { Collection, Key, Node } from "react-stately";
import { ListLayout } from "../shared/virtualizer/index.ts";

/** The rows of a tree collection in order: every node whose ancestors are all expanded. */
export function visibleNodes<T>(collection: Collection<Node<T>>): Node<T>[] {
  const out: Node<T>[] = [];
  for (let key = collection.getFirstKey(); key !== null; key = collection.getKeyAfter(key)) {
    const node = collection.getItem(key);
    if (node !== null) out.push(node);
  }
  return out;
}

/**
 * The layout of a tree under a `Virtualizer`: one row per visible node. A tree collection's own
 * iteration yields only the roots, so `ListLayout` alone would window just those.
 */
export class TreeLayout extends ListLayout {
  protected override rows<T>(collection: Collection<Node<T>>): readonly Node<T>[] {
    return visibleNodes(collection);
  }
}

/** What `aria-posinset` and `aria-setsize` say of a visible node. */
export interface TreePosition {
  readonly posInSet: number;
  readonly setSize: number;
}

/**
 * The position of every visible node among its siblings, in one pass over the rows. A tree
 * collection overwrites `node.index` with the row index, so the position cannot be read from it.
 */
export function treePositions<T>(rows: readonly Node<T>[]): ReadonlyMap<Key, TreePosition> {
  const counts = new Map<Key | null, number>();
  const at = new Map<Key, number>();
  for (const node of rows) {
    const parent = node.parentKey ?? null;
    const next = (counts.get(parent) ?? 0) + 1;
    counts.set(parent, next);
    at.set(node.key, next);
  }
  const out = new Map<Key, TreePosition>();
  for (const node of rows) {
    out.set(node.key, {
      posInSet: at.get(node.key) ?? 1,
      setSize: counts.get(node.parentKey ?? null) ?? 1,
    });
  }
  return out;
}

/**
 * Throws when two nodes of the tree share a key, collapsed branches included. Nested items are
 * built lazily, and a duplicate would silently replace the node in the collection's key map.
 */
export function assertUniqueTreeKeys<T>(collection: Collection<Node<T>>): void {
  const seen = new Set<Key>();
  const visit = (nodes: Iterable<Node<T>>): void => {
    for (const node of nodes) {
      if (seen.has(node.key)) {
        throw new Error(
          `Duplicate key ${JSON.stringify(node.key)} in tree: every item needs a unique \`id\`, nested items included.`,
        );
      }
      seen.add(node.key);
      if (node.hasChildNodes) visit(node.childNodes);
    }
  };
  visit(collection);
}

/** Whether `key` lies below `ancestor`. */
export function isBelow<T>(collection: Collection<Node<T>>, key: Key, ancestor: Key): boolean {
  let at = collection.getItem(key)?.parentKey ?? null;
  while (at !== null) {
    if (at === ancestor) return true;
    at = collection.getItem(at)?.parentKey ?? null;
  }
  return false;
}
