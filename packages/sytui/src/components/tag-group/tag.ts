import type { ReactElement } from "react";
import { CENTRED } from "../shared/control.ts";
import { defineCollectionItem, itemNode } from "../shared/collections/index.ts";
import type { ListItemProps, ListItemRenderValues } from "../shared/list-collection.ts";

export type TagRenderProps = ListItemRenderValues;

export type TagProps = ListItemProps;

export const TAG_CLASS_NAME = `${CENTRED} w-fit gap-1 bg-muted text-foreground data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[disabled]:text-muted-foreground data-[selected]:data-[disabled]:bg-accent data-[selected]:data-[disabled]:text-muted-foreground`;

/** Describes a tag for the `TagList` to render; never mounted. May hold a `Button slot="remove"`. */
export const Tag = defineCollectionItem(function Tag(_props: TagProps): ReactElement | null {
  return null;
}, itemNode);
