import type { TreeSnapshot } from "@sytui/controllers";

import { sameKey } from "../component-utils.ts";
import { MAX_TREE_DEPTH, MAX_TREE_SCAN, type TreeScanBudget } from "./tree-model.ts";
import type { TreeItem } from "./tree.ts";

export function sameTreeShape(
  left: readonly TreeItem[],
  right: TreeSnapshot["items"],
  leftAncestors: ReadonlySet<TreeItem> = new Set<TreeItem>(),
  rightAncestors: ReadonlySet<TreeSnapshot["items"][number]> = new Set<
    TreeSnapshot["items"][number]
  >(),
  depth = 0,
  budget: TreeScanBudget = { remaining: MAX_TREE_SCAN },
): boolean {
  if (depth > MAX_TREE_DEPTH || left.length !== right.length || budget.remaining <= 0) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (budget.remaining <= 0) return false;
    budget.remaining -= 1;
    const leftItem = left[index];
    const rightItem = right[index];
    if (leftItem === undefined || rightItem === undefined || !sameKey(leftItem.id, rightItem.id)) {
      return false;
    }
    if (leftAncestors.has(leftItem) || rightAncestors.has(rightItem)) return false;
    const leftChildren = leftItem.children;
    const rightChildren = rightItem.children;
    const leftCount = leftChildren?.length ?? 0;
    const rightCount = rightChildren?.length ?? 0;
    const leftHasChildren = leftItem.hasChildren === true || leftCount > 0;
    const rightHasChildren = rightItem.hasChildren === true || rightCount > 0;
    if (leftCount !== rightCount || leftHasChildren !== rightHasChildren) return false;
    if (leftCount > 0 && leftChildren !== undefined && rightChildren !== undefined) {
      const nextLeftAncestors = new Set<TreeItem>(leftAncestors);
      nextLeftAncestors.add(leftItem);
      const nextRightAncestors = new Set<TreeSnapshot["items"][number]>(rightAncestors);
      nextRightAncestors.add(rightItem);
      if (
        !sameTreeShape(
          leftChildren,
          rightChildren,
          nextLeftAncestors,
          nextRightAncestors,
          depth + 1,
          budget,
        )
      ) {
        return false;
      }
    }
  }
  return true;
}
