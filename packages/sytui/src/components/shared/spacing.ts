import { createContext, useContext } from "react";

import { usePixelRoute } from "./route.ts";

/** Label, control, description and error of one field, with no gap rows. */
export const FIELD_STACK = "flex flex-col";

/**
 * The gap between a control and the text below it, on the Kitty route only. Layout is in whole
 * cells on both routes, so a margin of a few pixels would grow to a whole row.
 */
export const FIELD_HELP_DROP_CLASS_NAME = "translate-y-[3px]";

/** Between fields: a nonzero gap is a whole row on the cell route and 16px on the pixel route. */
export const FORM_STACK = "flex flex-col gap-[16px]";

/** Rows between a trigger and its popup, so the popup never sits on the focus ring. */
export const POPUP_OFFSET = 1;

/** Whether a popup's own border, which takes a row of cells, already keeps a list off its corners. */
export const FramedListContext = createContext(false);

/**
 * Space above the first and below the last row of a list drawn as a card, so their highlight stays
 * clear of the rounded corners: 4px where layout is in pixels, one row on the Kitty route where it
 * is in cells. Cells draw no corner to clear, and a row there would be an empty one.
 */
export function useCardPadding(applies = true): string {
  const framed = useContext(FramedListContext);
  return usePixelRoute() && applies && !framed ? " py-1" : "";
}
