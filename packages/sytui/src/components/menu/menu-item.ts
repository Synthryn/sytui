import { ROW_STATES } from "../shared/row.ts";
import type { ReactElement } from "react";
import type { Key } from "react-stately";
import { defineCollectionItem, itemNode } from "../shared/collections/index.ts";
import type { StateEvent } from "../shared/events.ts";
import type { ListItemRenderValues } from "../shared/list-collection.ts";
import type { RenderProps } from "../shared/props-render.ts";

export interface MenuItemRenderProps extends ListItemRenderValues {
  /** The item opens a submenu (it is the first child of a `SubmenuTrigger`). */
  hasSubmenu: boolean;
  /** Its submenu is open. */
  isOpen: boolean;
}

export interface MenuItemProps extends RenderProps<MenuItemRenderProps> {
  /** The item's key; unique in the menu. */
  id?: Key;
  /** The text typeahead matches; defaults to string children, then `aria-label`. */
  textValue?: string;
  "aria-label"?: string;
  isDisabled?: boolean;
  /** Runs when the item is pressed or Enter or Space is pressed on it (alongside the menu's `onAction`). */
  onAction?: () => void;
  /** Close the menu after this item. Default: unless the menu selects several items. */
  closeOnSelect?: boolean;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  /** Not a prop: running an item is `onAction`, choosing it `onSelectionChange` on its collection. */
  onClick?: "SyTUI has no onClick: use onAction or onSelectionChange";
}

/** Default utilities (theme tokens only; hover, focus and selection shades come from `data-*`). */
export const MENU_ITEM_CLASS_NAME = `flex px-2 rounded-md ${ROW_STATES}`;

/**
 * One command of a `Menu`. The `Menu` renders it: this element only describes the item (its `id`
 * is the key, its `children` the content), so it is never mounted itself.
 */
export const MenuItem = defineCollectionItem(function MenuItem(
  _props: MenuItemProps,
): ReactElement | null {
  return null;
}, itemNode);
