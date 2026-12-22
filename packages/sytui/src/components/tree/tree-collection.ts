import type { Collection, Key, Node } from "react-stately";
import { ListLayout } from "../shared/virtualizer/index.ts";

export function visibleNodes<T>(collection: Collection<Node<T>>): Node<T>[] {
  const out: Node<T>[] = [];
  for (let key = collection.getFirstKey(); key !== null; key = collection.getKeyAfter(key)) {
    const node = collection.getItem(key);
    if (node !== null) out.push(node);
  }
  return out;
}

/** A tree collection's own iteration yields only the roots, so `ListLayout` would window just those. */
export class TreeLayout extends ListLayout {
  protected override rows<T>(collection: Collection<Node<T>>): readonly Node<T>[] {
    return visibleNodes(collection);
  }
}

export interface TreePosition {
  readonly posInSet: number;
  readonly setSize: number;
}

/** A tree collection overwrites `node.index` with the row index, so positions are counted here. */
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

/** Nested items are built lazily, and a duplicate key would silently replace a node. */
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

export function isBelow<T>(collection: Collection<Node<T>>, key: Key, ancestor: Key): boolean {
  let at = collection.getItem(key)?.parentKey ?? null;
  while (at !== null) {
    if (at === ancestor) return true;
    at = collection.getItem(at)?.parentKey ?? null;
  }
  return false;
}
