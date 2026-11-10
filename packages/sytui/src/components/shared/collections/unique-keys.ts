import type { Collection, Key, Node } from "react-stately";

/**
 * Throws when two nodes of `collection` share a key. The list collection keeps one node per key,
 * so a duplicate would silently drop an item; section children are checked too. Call it where a
 * component builds its collection (`useMemo` on the collection).
 */
export function assertUniqueKeys(collection: Collection<Node<unknown>>): void {
  const seen = new Set<Key>();
  const visit = (nodes: Iterable<Node<unknown>>): void => {
    for (const node of nodes) {
      if (seen.has(node.key)) {
        throw new Error(
          `Duplicate key ${JSON.stringify(node.key)} in collection: every item and section needs a unique \`id\`.`,
        );
      }
      seen.add(node.key);
      if (node.type === "section") visit(node.childNodes);
    }
  };
  visit(collection);
}
