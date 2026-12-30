import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { usePixelLayout } from "../../react/root-context.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface SeparatorRenderProps extends RenderValues {
  orientation: "horizontal" | "vertical";
}

export interface SeparatorProps extends Omit<RenderProps<SeparatorRenderProps>, "children"> {
  id?: string;
  /** Default `"horizontal"`. */
  orientation?: "horizontal" | "vertical";
  /** Gives a separator an accessible name; without it the separator publishes nothing. */
  "aria-label"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const SeparatorContext = createSlotContext<SeparatorProps, DirectHandle>();

/** A border lies on the edge of its cell; on pixels the line is painted in the middle of it. */
export const SEPARATOR_CLASS_NAMES = {
  horizontal: "w-full border-t border-border pixel:translate-y-[7px]",
  vertical: "self-stretch border-l border-border pixel:translate-x-[3px]",
} as const;

/** `layout: "pixels"`: the border is a box one pixel wide, so margins keep the room of its row. */
const PIXEL_LAYOUT_CLASS_NAMES = {
  horizontal: "w-full border-t border-border mt-[7px] mb-2",
  vertical: "self-stretch border-l border-border ml-[3px] mr-1",
} as const;

/** A rule between groups of content. */
export function Separator(props: SeparatorProps): ReactElement {
  const [merged, ref] = useContextProps(props, SeparatorContext);
  const orientation = merged.orientation ?? "horizontal";
  const classNames = usePixelLayout() ? PIXEL_LAYOUT_CLASS_NAMES : SEPARATOR_CLASS_NAMES;
  const resolved = useRenderProps({
    ...merged,
    values: { orientation },
    defaultClassName: classNames[orientation],
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      role: "separator",
      "aria-orientation": orientation,
      ref,
    }),
  );
}
