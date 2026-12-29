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

export const TREE_ITEM_CLASS_NAME =
  "flex flex-row items-center gap-2 px-2 rounded-md text-foreground data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[selected]:bg-accent data-[selected]:text-accent-foreground data-[selected]:data-[hovered]:bg-accent/80 data-[selected]:data-[hovered]:data-[focus-visible]:bg-ring data-[focus-visible]:bg-ring data-[hovered]:data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[selected]:data-[focus-visible]:bg-ring data-[selected]:data-[focus-visible]:text-ring-foreground data-[selected]:data-[focus-visible]:font-bold data-[disabled]:text-muted-foreground data-[dragging]:text-muted-foreground data-[drop-target]:bg-muted data-[drop-target]:underline";

function isIterable(value: unknown): value is Iterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.iterator in value;
}

function propOf(element: ReactElement, name: string): unknown {
  const props: unknown = element.props;
  return typeof props === "object" && props !== null ? Reflect.get(props, name) : undefined;
}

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

/** Describes a row (its `id` is the key) for the `Tree` to render; never mounted. */
export const TreeItem = defineCollectionItem(function TreeItem(
  _props: TreeItemProps,
): ReactElement | null {
  return null;
}, treeItemNode);
