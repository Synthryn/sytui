import type { ReactElement, ReactNode } from "react";
import type { Key } from "react-stately";
import { defineCollectionItem, sectionNode } from "../shared/collections/index.ts";
import type { ClassNameProp, RenderValues, StyleProp } from "../shared/props-render.ts";

export type ListBoxSectionRenderProps = RenderValues;

export interface ListBoxSectionProps<T = object> {
  /** The section's key; unique in the collection. */
  id?: Key;
  /** Names the group when it has no `Header`. */
  "aria-label"?: string;
  className?: ClassNameProp<ListBoxSectionRenderProps>;
  style?: StyleProp<ListBoxSectionRenderProps>;
  /** The objects `children` renders as items, when `children` is a function. */
  items?: Iterable<T>;
  /** A `Header` first, then items; or a function of each of `items`. */
  children?: ReactNode | ((item: T) => ReactNode);
}

export const LIST_BOX_SECTION_CLASS_NAME = "flex flex-col";

/**
 * A titled group of `ListBox` options: a `Header` child names it, the other children are its
 * items. The `ListBox` renders it; this element only describes the section.
 */
export const ListBoxSection = defineCollectionItem(function ListBoxSection<T = object>(
  _props: ListBoxSectionProps<T>,
): ReactElement | null {
  return null;
}, sectionNode);
