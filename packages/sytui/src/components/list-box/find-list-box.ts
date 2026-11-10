import { isValidElement, type ReactElement } from "react";
import { childrenOf } from "../shared/collections/resolve-children.ts";
import { ListBox, type ListBoxProps } from "./list-box.ts";

function isListBox(node: unknown): node is ReactElement<ListBoxProps<unknown>> {
  return isValidElement(node) && node.type === ListBox;
}

/**
 * The `ListBox` element among `node` and its descendants: a select or combo box builds its
 * state from the items it holds, while the list itself renders inside the popover.
 */
export function findListBox(node: unknown): ReactElement<ListBoxProps<unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findListBox(child);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (isListBox(node)) return node;
  return isValidElement(node) ? findListBox(childrenOf(node)) : undefined;
}
