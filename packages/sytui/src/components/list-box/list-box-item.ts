import type { ReactElement } from "react";
import { defineCollectionItem, itemNode } from "../shared/collections/index.ts";
import type { ListItemProps, ListItemRenderValues } from "../shared/list-collection.ts";

export type ListBoxItemRenderProps = ListItemRenderValues;

export type ListBoxItemProps = ListItemProps;

/** Default utilities (theme tokens only; hover, focus and selection shades come from `data-*`). */
export const LIST_BOX_ITEM_CLASS_NAME =
  "flex px-2 rounded-md text-foreground data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[selected]:bg-accent data-[selected]:text-accent-foreground data-[selected]:data-[hovered]:bg-accent/80 data-[selected]:data-[hovered]:data-[focus-visible]:bg-ring data-[focus-visible]:bg-ring data-[hovered]:data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[selected]:data-[focus-visible]:bg-ring data-[selected]:data-[focus-visible]:text-ring-foreground data-[selected]:data-[focus-visible]:font-bold data-[disabled]:text-muted-foreground data-[dragging]:text-muted-foreground data-[drop-target]:bg-muted data-[drop-target]:underline";

/**
 * One option of a `ListBox`. The `ListBox` renders it: this element only describes the item (its
 * `id` is the key, its `children` the content), so it is never mounted itself.
 */
export const ListBoxItem = defineCollectionItem(function ListBoxItem(
  _props: ListBoxItemProps,
): ReactElement | null {
  return null;
}, itemNode);
