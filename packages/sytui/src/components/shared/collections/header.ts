import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../../react/index.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../props-render.ts";
import { createSlotContext, useContextProps } from "../slots.ts";

export type HeaderRenderProps = RenderValues;

export interface HeaderProps extends RenderProps<HeaderRenderProps> {
  id?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Header`: a section supplies the `id` its group is labelled by. */
export const HeaderContext = createSlotContext<HeaderProps, DirectHandle>();

export const HEADER_CLASS_NAME = "text-muted-foreground font-bold";

function HeaderComponent(props: HeaderProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, HeaderContext);
  const resolved = useRenderProps({ ...merged, values: {}, defaultClassName: HEADER_CLASS_NAME });
  return createElement("span", toIntrinsicProps({ ...merged, ...resolved, ref }));
}

/**
 * The heading of a collection section (`ListBoxSection`, `MenuSection`, ...): the first child of
 * the section. The section node keeps the element as its `rendered` content and the
 * collection component renders it. Placed anywhere else in a collection it is an error.
 */
export const Header = Object.assign(HeaderComponent, {
  getCollectionNode(): never {
    throw new Error("<Header> must be a child of a collection section, before its items.");
  },
});
