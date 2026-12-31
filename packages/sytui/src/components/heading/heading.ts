import { Children, createElement, isValidElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useDrawing } from "../../react/root-context.ts";
import { cn } from "../../jsx/class-names.ts";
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

/** Type scale by level: level 1 `text-3xl` down to level 6 `text-sm`. */
const HEADING_SIZE_CLASS = ["text-3xl", "text-2xl", "text-xl", "text-lg", "text-base", "text-sm"];

/**
 * Cells have one text size, so there the levels differ by decoration, weight and the muted colour.
 * The titles keep the colour of text: a coloured, underlined line reads as a link.
 */
export const HEADING_CELL_CLASS: readonly string[] = [
  "underline",
  "",
  "italic",
  "font-normal italic",
  "text-muted-foreground",
  "text-muted-foreground italic",
];

/** A `heading` role text. */
export function Heading(props: HeadingProps): ReactElement {
  const [merged, ref] = useContextProps(props, HeadingContext);
  const { level = 3 } = merged;
  const cells = useDrawing() === "cells";
  const resolved = useRenderProps({
    ...merged,
    values: {},
    defaultClassName: cn(
      HEADING_CLASS_NAME,
      HEADING_SIZE_CLASS[level - 1],
      cells && HEADING_CELL_CLASS[level - 1],
    ),
  });
  // An element inside (a disclosure trigger, say) cannot live in a text: the heading is a box then.
  const holdsElement = Children.toArray(resolved.children).some(isValidElement);
  return createElement(
    holdsElement ? "div" : "span",
    toIntrinsicProps({ ...merged, ...resolved, role: "heading", "aria-level": level, ref }),
  );
}
