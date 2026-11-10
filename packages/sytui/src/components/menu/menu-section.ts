import type { ReactElement, ReactNode } from "react";
import type { Key } from "react-stately";
import { defineCollectionItem, sectionNode } from "../shared/collections/index.ts";
import type { ClassNameProp, RenderValues, StyleProp } from "../shared/props-render.ts";

export type MenuSectionRenderProps = RenderValues;

export interface MenuSectionProps<T = object> {
  /** The section's key; unique in the menu. */
  id?: Key;
  /** Names the group when it has no `Header`. */
  "aria-label"?: string;
  className?: ClassNameProp<MenuSectionRenderProps>;
  style?: StyleProp<MenuSectionRenderProps>;
  /** The objects `children` renders as items, when `children` is a function. */
  items?: Iterable<T>;
  /** A `Header` first, then items; or a function of each of `items`. */
  children?: ReactNode | ((item: T) => ReactNode);
}

export const MENU_SECTION_CLASS_NAME = "flex flex-col";

/**
 * A titled group of `Menu` items: a `Header` child names it, the other children are its items.
 * The `Menu` renders it; this element only describes the section.
 */
export const MenuSection = defineCollectionItem(function MenuSection<T = object>(
  _props: MenuSectionProps<T>,
): ReactElement | null {
  return null;
}, sectionNode);
