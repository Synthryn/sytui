import type { ReactElement } from "react";
import { HIT_TARGET_HEIGHT } from "../shared/sizing.ts";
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
}

/** Default utilities (theme tokens only; hover, focus and selection shades come from `data-*`). */
export const MENU_ITEM_CLASS_NAME = `flex px-2 ${HIT_TARGET_HEIGHT} rounded-lg text-foreground data-[hovered]:bg-muted data-[focus-visible]:underline data-[focus-visible]:bg-muted data-[selected]:bg-accent data-[selected]:text-accent-foreground data-[disabled]:text-muted-foreground`;

/**
 * One command of a `Menu`. The `Menu` renders it: this element only describes the item (its `id`
 * is the key, its `children` the content), so it is never mounted itself.
 */
export const MenuItem = defineCollectionItem(function MenuItem(
  _props: MenuItemProps,
): ReactElement | null {
  return null;
}, itemNode);
