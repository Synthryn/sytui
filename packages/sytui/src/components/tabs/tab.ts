import type { ReactElement } from "react";
import { HIT_TARGET_HEIGHT } from "../shared/sizing.ts";
import type { Key } from "react-stately";
import { defineCollectionItem, itemNode } from "../shared/collections/index.ts";
import type { StateEvent } from "../shared/events.ts";
import type { ListItemRenderValues } from "../shared/list-collection.ts";
import type { RenderProps } from "../shared/props-render.ts";

export type TabRenderProps = ListItemRenderValues;

export interface TabProps extends RenderProps<TabRenderProps> {
  /** The tab's key: the `id` of the `TabPanel` it shows; unique in the list. */
  id?: Key;
  /** The text typeahead matches; defaults to string children, then `aria-label`. */
  textValue?: string;
  "aria-label"?: string;
  isDisabled?: boolean;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
}

export const TAB_CLASS_NAME = `relative flex w-fit px-4 ${HIT_TARGET_HEIGHT} rounded-md text-foreground data-[hovered]:bg-muted data-[focus-visible]:underline data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[disabled]:text-muted-foreground`;

/** Describes a tab for the `TabList` to render; never mounted. */
export const Tab = defineCollectionItem(function Tab(_props: TabProps): ReactElement | null {
  return null;
}, itemNode);
