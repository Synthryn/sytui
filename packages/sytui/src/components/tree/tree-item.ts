import type { ReactElement, ReactNode } from "react";
import {
  Collection,
  childPartials,
  defineCollectionItem,
  flattenChildren,
  itemNode,
  resolveCollectionChildren,
  type CollectionContext,
  type PartialNode,
} from "../shared/collections/index.ts";
import { invalidationOf } from "../shared/collections/invalidation.ts";
import type { ListItemProps, ListItemRenderValues } from "../shared/list-collection.ts";
import type { ClassNameProp, StyleProp } from "../shared/props-render.ts";
import { TreeItemContent } from "./tree-item-content.ts";

/** What a tree item's `className`, `style` and content functions receive. */
export interface TreeItemRenderProps extends ListItemRenderValues {
  /** The item has nested items. */
  hasChildItems: boolean;
  /** Depth in the tree, 1 for a root item (`aria-level`). */
  level: number;
  isExpanded: boolean;
}

export interface TreeItemProps extends Omit<ListItemProps, "className" | "style" | "children"> {
  className?: ClassNameProp<TreeItemRenderProps>;
  style?: StyleProp<TreeItemRenderProps>;
  /** A `TreeItemContent`, then the nested `TreeItem`s (or a `Collection` of them). */
  children?: ReactNode;
  /** Shows the item as expandable though its nested items are not loaded yet. */
  hasChildItems?: boolean;
}

/** Vertical padding of a row that sizes itself; a virtualized row has the height its layout gives it and centres its content. */
export const TREE_ITEM_PADDING_CLASS_NAME = "py-[8px]";

/** Default utilities of the row (theme tokens only; hover, focus and selection shades come from `data-*`). */
export const TREE_ITEM_CLASS_NAME =
  "flex flex-row items-center gap-2 px-2 rounded-md text-foreground data-[hovered]:bg-muted data-[focus-visible]:underline data-[selected]:bg-accent data-[selected]:text-accent-foreground data-[disabled]:text-muted-foreground data-[dragging]:text-muted-foreground data-[drop-target]:bg-muted data-[drop-target]:underline";

function isIterable(value: unknown): value is Iterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.iterator in value;
}

function propOf(element: ReactElement, name: string): unknown {
  const props: unknown = element.props;
  return typeof props === "object" && props !== null ? Reflect.get(props, name) : undefined;
}

/** Whether `element`, a child of a `TreeItem`, brings at least one nested item. */
function bringsItems(element: ReactElement): boolean {
  if (element.type !== Collection) return true;
  const items = propOf(element, "items");
  if (isIterable(items)) return items[Symbol.iterator]().next().done !== true;
  const children = propOf(element, "children");
  if (Array.isArray(children)) return children.length > 0;
  return children !== undefined && children !== null && typeof children !== "function";
}

function treeItemNode(props: TreeItemProps, context: CollectionContext): PartialNode {
  const elements = flattenChildren(
    resolveCollectionChildren(props.children, invalidationOf(props)),
  );
  const content = elements.find((element) => element.type === TreeItemContent);
  if (content === undefined) {
    throw new Error(
      `<TreeItem${props.id === undefined ? "" : ` id=${JSON.stringify(props.id)}`}> needs a <TreeItemContent> child.`,
    );
  }
  const nested = elements.filter((element) => element !== content);
  const text = propOf(content, "children");
  const base = itemNode(
    props.textValue === undefined && typeof text === "string" && text !== ""
      ? { ...props, textValue: text }
      : props,
    context,
  );
  return {
    ...base,
    props,
    rendered: content,
    hasChildNodes: props.hasChildItems ?? nested.some(bringsItems),
    *childNodes() {
      yield* childPartials(props, nested, "item", false);
    },
  };
}

/**
 * One row of a `Tree`: a `TreeItemContent` first, then the items nested below it. The `Tree`
 * renders it, so this element only describes the row (its `id` is the key) and is never mounted.
 */
export const TreeItem = defineCollectionItem(function TreeItem(
  _props: TreeItemProps,
): ReactElement | null {
  return null;
}, treeItemNode);
