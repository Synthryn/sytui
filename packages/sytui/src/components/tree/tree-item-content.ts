import type { ReactElement } from "react";
import type { ChildrenProp } from "../shared/props-render.ts";
import type { TreeItemRenderProps } from "./tree-item.ts";

export interface TreeItemContentProps {
  /** The row's content, or a function of the row's state (`isExpanded`, `hasChildItems`, `level`, ...). */
  children?: ChildrenProp<TreeItemRenderProps>;
}

/**
 * The content of a `TreeItem` (its first child; nested `TreeItem`s follow). The `Tree` renders it
 * as the row, so this element only describes it and is never mounted itself. Inside it
 * `Button slot="chevron"` expands and collapses the row.
 */
export const TreeItemContent = Object.assign(
  function TreeItemContent(_props: TreeItemContentProps): ReactElement | null {
    return null;
  },
  {
    getCollectionNode(): never {
      throw new Error("<TreeItemContent> must be a child of a <TreeItem>.");
    },
  },
);
