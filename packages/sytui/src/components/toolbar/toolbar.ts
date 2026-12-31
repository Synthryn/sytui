import { createElement, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useDrawing } from "../../react/root-context.ts";
import { InToolbarContext, useRovingFocus } from "../shared/roving-focus.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useMergedRefs } from "../shared/utils.ts";
import { ControlSizeContext, useControl, type TextSize } from "../shared/control.ts";

export interface ToolbarRenderProps extends RenderValues {
  orientation: "horizontal" | "vertical";
}

export interface ToolbarProps extends RenderProps<ToolbarRenderProps> {
  id?: string;
  /** Default `"horizontal"`: Left and Right move focus; `"vertical"` uses Up and Down. */
  orientation?: "horizontal" | "vertical";
  /** One size for every control in the bar; a control's own `size` wins. */
  size?: TextSize;
  /** A toolbar publishes to accessibility only with a name. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ToolbarContext = createSlotContext<ToolbarProps, DirectHandle>();

/** Arrow keys move between the controls; Tab leaves the toolbar and returns to the last one. */
export function Toolbar(props: ToolbarProps): ReactElement {
  const [merged, ref] = useContextProps(props, ToolbarContext);
  const orientation = merged.orientation ?? "horizontal";
  const root = useRef<DirectHandle | null>(null);
  const rootRef = useMergedRefs<DirectHandle>(root, ref);
  const roving = useRovingFocus(root, orientation);
  const { size } = useControl(merged.size);
  // On cells one cell between two controls reads as one run: the row leaves two.
  const gap = useDrawing() === "cells" ? "gap-[2ch]" : "gap-1";
  const resolved = useRenderProps({
    ...merged,
    values: { orientation },
    defaultClassName:
      orientation === "vertical" ? "flex flex-col gap-1" : `flex flex-row items-center ${gap}`,
  });
  const bar = createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-orientation": orientation,
      ...resolved,
      ...roving,
      role: "toolbar",
      ref: rootRef,
    }),
  );
  return createElement(
    ControlSizeContext.Provider,
    { value: size },
    createElement(InToolbarContext.Provider, { value: true }, bar),
  );
}
