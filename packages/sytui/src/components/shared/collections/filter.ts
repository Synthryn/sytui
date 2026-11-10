import { createContext } from "react";
import type { Node } from "react-stately";

/** Whether an item whose text is `textValue` stays in the collection. */
export type ItemFilter = (textValue: string) => boolean;

/**
 * The filter every list-like collection below applies to its items: an `Autocomplete` provides it
 * (its input text decides), a collection without one shows everything.
 */
export const CollectionFilterContext = createContext<ItemFilter | null>(null);

/** `nodes` without the items `matches` rejects; a section stays while one of its items does. */
export function filterNodes<Item>(
  nodes: Iterable<Node<Item>>,
  matches: ItemFilter,
): Iterable<Node<Item>> {
  const kept: Node<Item>[] = [];
  for (const node of nodes) {
    if (node.type === "section" && node.hasChildNodes) {
      const children = [...filterNodes(node.childNodes, matches)];
      if (children.some((child) => child.type === "item")) {
        kept.push({ ...node, childNodes: children });
      }
    } else if (node.type !== "item" || matches(node.textValue)) kept.push(node);
  }
  return kept;
}
