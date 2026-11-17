import type { ReactElement } from "react";
import { HIT_TARGET_HEIGHT } from "../shared/sizing.ts";
import { defineCollectionItem, itemNode } from "../shared/collections/index.ts";
import type { ListItemProps, ListItemRenderValues } from "../shared/list-collection.ts";

export type TagRenderProps = ListItemRenderValues;

export type TagProps = ListItemProps;

/** Default utilities (theme tokens only; hover, focus and selection shades come from `data-*`). */
export const TAG_CLASS_NAME = `flex w-fit flex-row gap-1 px-2 ${HIT_TARGET_HEIGHT} rounded-lg text-foreground data-[hovered]:bg-muted data-[focus-visible]:underline data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[disabled]:text-muted-foreground`;

/**
 * One tag of a `TagList`. The `TagList` renders it: this element only describes the tag (its
 * `id` is the key, its `children` the content), so it is never mounted itself. The content may
 * hold a `Button slot="remove"`.
 */
export const Tag = defineCollectionItem(function Tag(_props: TagProps): ReactElement | null {
  return null;
}, itemNode);
