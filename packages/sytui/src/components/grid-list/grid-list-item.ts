import type { ReactElement } from "react";
import { defineCollectionItem, itemNode } from "../shared/collections/index.ts";
import type { ListItemProps, ListItemRenderValues } from "../shared/list-collection.ts";
import { ROW_DRAG_STATES, ROW_STATES } from "../shared/row.ts";

export type GridListItemRenderProps = ListItemRenderValues;

export type GridListItemProps = ListItemProps;

/** Default utilities of the row (theme tokens only; hover, focus and selection shades come from `data-*`). */
export const GRID_LIST_ITEM_CLASS_NAME = `flex flex-row items-center gap-2 px-2 rounded-md ${ROW_STATES} ${ROW_DRAG_STATES}`;

/**
 * One row of a `GridList`. The `GridList` renders it: this element only describes the row (its
 * `id` is the key, its `children` the content), so it is never mounted itself. The content may
 * hold buttons and a `Checkbox slot="selection"`.
 */
export const GridListItem = defineCollectionItem(function GridListItem(
  _props: GridListItemProps,
): ReactElement | null {
  return null;
}, itemNode);
