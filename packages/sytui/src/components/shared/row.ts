import { createElement, type ReactElement, type ReactNode } from "react";

/**
 * How a row of a list, menu, tree or grid shows hover, press, selection, focus and disabled. A
 * theme's `secondary` may equal its `accent`, so a press has a tint of its own.
 */
export const ROW_STATES =
  "text-foreground data-[hovered]:bg-hover data-[pressed]:bg-primary/30 data-[pressed]:text-foreground data-[selected]:bg-accent data-[selected]:text-accent-foreground data-[selected]:data-[hovered]:bg-accent/80 data-[selected]:data-[pressed]:bg-accent/60 data-[focus-visible]:bg-focus data-[hovered]:data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground data-[pressed]:data-[focus-visible]:text-focus-foreground data-[pressed]:data-[focus-visible]:bg-focus data-[selected]:data-[focus-visible]:bg-focus data-[selected]:data-[focus-visible]:text-focus-foreground data-[selected]:data-[hovered]:data-[focus-visible]:bg-focus data-[selected]:data-[focus-visible]:font-bold data-[disabled]:text-muted-foreground data-[selected]:data-[disabled]:text-muted-foreground";

/** A row that can be dragged and dropped on. */
export const ROW_DRAG_STATES =
  "data-[dragging]:text-muted-foreground data-[drop-target]:bg-muted data-[drop-target]:underline";

/** The classes of what a list, menu or grid says while it holds nothing: inset like its items. */
export const EMPTY_CLASS_NAME = "px-2 text-muted-foreground";

/** That line as a child of a list or menu, or nothing when the app gave no text for it. */
export function emptyRow(children: ReactNode): ReactElement[] {
  if (children === undefined) return [];
  return [createElement("div", { key: "empty", className: EMPTY_CLASS_NAME }, children)];
}
