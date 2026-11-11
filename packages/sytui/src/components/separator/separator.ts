import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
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

export const SEPARATOR_CLASS_NAMES = {
  horizontal: "w-full border-t border-border",
  vertical: "h-full border-l border-border",
} as const;

/** A rule between groups of content. */
export function Separator(props: SeparatorProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, SeparatorContext);
  const orientation = merged.orientation ?? "horizontal";
  const resolved = useRenderProps({
    ...merged,
    values: { orientation },
    defaultClassName: SEPARATOR_CLASS_NAMES[orientation],
  });
  return createElement(
    "view",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      role: "separator",
      "aria-orientation": orientation,
      ref,
    }),
  );
}
