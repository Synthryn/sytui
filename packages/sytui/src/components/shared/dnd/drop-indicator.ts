import { createElement, useContext, type ReactElement } from "react";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../props-render.ts";
import { CollectionDndContext } from "./context.ts";
import type { DropTarget } from "./types.ts";

export interface DropIndicatorRenderProps extends RenderValues {
  /** The drag would drop here. */
  isDropTarget: boolean;
}

export interface DropIndicatorProps extends RenderProps<DropIndicatorRenderProps> {
  /** The position the indicator stands for: what `renderDropIndicator` receives. */
  target: DropTarget;
}

export const DROP_INDICATOR_CLASS_NAME = {
  vertical: "h-[16px] bg-primary",
  horizontal: "w-[8px] h-full bg-primary",
};

/**
 * The mark of a drop position between two items. Inside a collection it shows only while the drag
 * would drop at `target` (the collection renders it where it should be); outside one it always
 * shows, to preview its styling.
 */
export function DropIndicator(props: DropIndicatorProps): ReactElement | null {
  const dnd = useContext(CollectionDndContext);
  const current = dnd?.target ?? null;
  const isDropTarget =
    dnd === null ||
    (current !== null &&
      current.type === props.target.type &&
      (current.type === "root" ||
        (props.target.type === "item" &&
          current.key === props.target.key &&
          current.dropPosition === props.target.dropPosition)));
  const { children, ...resolved } = useRenderProps({
    ...props,
    values: { isDropTarget },
    defaultClassName: DROP_INDICATOR_CLASS_NAME[dnd?.adapter.orientation ?? "vertical"],
  });
  if (!isDropTarget) return null;
  return createElement(
    "view",
    toIntrinsicProps({
      ...resolved,
      "aria-label": dnd?.describe(props.target),
      ref: dnd?.indicatorRef,
    }),
    children,
  );
}
