import type { ReactElement } from "react";
import { HIT_TARGET_HEIGHT } from "../shared/sizing.ts";
import { defineCollectionItem, itemNode } from "../shared/collections/index.ts";
import type { ListItemProps, ListItemRenderValues } from "../shared/list-collection.ts";

export type TagRenderProps = ListItemRenderValues;

export type TagProps = ListItemProps;

export const TAG_CLASS_NAME = `flex w-fit flex-row gap-1 px-4 ${HIT_TARGET_HEIGHT} rounded-full bg-muted text-foreground ring-1 ring-border data-[hovered]:bg-secondary data-[focus-visible]:underline data-[selected]:bg-primary data-[selected]:ring-primary data-[selected]:text-primary-foreground data-[disabled]:text-muted-foreground`;

/** Describes a tag for the `TagList` to render; never mounted. May hold a `Button slot="remove"`. */
export const Tag = defineCollectionItem(function Tag(_props: TagProps): ReactElement | null {
  return null;
}, itemNode);
