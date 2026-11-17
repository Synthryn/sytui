import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export type HeadingRenderProps = RenderValues;

export interface HeadingProps extends RenderProps<HeadingRenderProps> {
  id?: string;
  /** Heading level 1 to 6 (default 3): published as `aria-level` for style evidence. */
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Heading`: a parent (a dialog, a card) supplies the props of its heading. */
export const HeadingContext = createSlotContext<HeadingProps, DirectHandle>();

export const HEADING_CLASS_NAME = "text-foreground font-bold";

/** Type size of each level, largest first (a no-op on cells, where a row is one size). */
const HEADING_LEVEL_CLASS_NAMES = [
  "text-3xl",
  "text-2xl",
  "text-xl",
  "text-lg",
  "text-base",
  "text-sm",
] as const;

/** A `heading` role text. */
export function Heading(props: HeadingProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, HeadingContext);
  const { level = 3 } = merged;
  const resolved = useRenderProps({
    ...merged,
    values: {},
    defaultClassName: `${HEADING_CLASS_NAME} ${HEADING_LEVEL_CLASS_NAMES[level - 1]}`,
  });
  return createElement(
    "span",
    toIntrinsicProps({ ...merged, ...resolved, role: "heading", "aria-level": level, ref }),
  );
}
