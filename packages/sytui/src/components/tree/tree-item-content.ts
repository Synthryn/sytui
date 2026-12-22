import type { ReactElement } from "react";
import type { ChildrenProp } from "../shared/props-render.ts";
import type { TreeItemRenderProps } from "./tree-item.ts";

export interface TreeItemContentProps {
  children?: ChildrenProp<TreeItemRenderProps>;
}

/** The first child of a `TreeItem`, rendered by the `Tree` as its row; never mounted itself. */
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
