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

// A border is a pixel-thin line on the pixel route and one box-drawing row or column on cells.
const DROP_INDICATOR_CLASS_NAME = {
  vertical: "h-0 border-t-2 border-primary",
  horizontal: "w-0 h-full border-l-2 border-primary",
  root: "px-2 text-primary",
};

/**
 * The mark of a drop position: a thin line between two items, or for the `root` target (the
 * collection itself) a "Drop here" label that `children` replace. Inside a collection it shows only
 * while the drag would drop at `target` (the collection renders it where it should be); outside one
 * it always shows, to preview its styling.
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
    defaultChildren:
      props.target.type === "root"
        ? createElement("span", null, dnd?.dropHereLabel() ?? "Drop here")
        : undefined,
    // The line has no height or width of its own, so content of the author's would be squashed into it.
    defaultClassName:
      props.target.type === "root"
        ? DROP_INDICATOR_CLASS_NAME.root
        : props.children === undefined
          ? DROP_INDICATOR_CLASS_NAME[dnd?.adapter.orientation ?? "vertical"]
          : "",
  });
  if (!isDropTarget) return null;
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      "aria-label": dnd?.describe(props.target),
      ref: dnd?.indicatorRef,
    }),
    children,
  );
}
