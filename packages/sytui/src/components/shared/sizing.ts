import type { ControlSizeProp } from "./control.ts";

/** @deprecated the tables of this file; `control.ts` has the one table of sizes. */
export type ControlSize = "sm" | "md" | "lg";
export type { ControlSizeProp };

/**
 * `hitSlop` of a control that draws less than 48 by 48 CSS px: the engine grows its hit area to the
 * covering cells, without changing layout or taking clicks from a neighbour's visible bounds.
 */
export const HIT_SLOP = 48;

/** The height of a chip or a tab, which draws its 48 px (rounded up to whole cells) rather than only reaching for it. */
export const HIT_TARGET_HEIGHT = "items-center min-h-[calc(48px+0.49ch)]";

/** Corner radius of a control: a one-row control keeps a tighter corner, or its ring would round into a pill that cuts into the text. */
export const CONTROL_RADIUS: Readonly<Record<ControlSize, string>> = Object.freeze({
  sm: "rounded",
  md: "rounded-md",
  lg: "rounded-md",
});

/** Padding of the visible box of a control that holds its text itself; vertical padding comes in whole rows. */
export const CONTROL_PADDING: Readonly<Record<ControlSize, string>> = Object.freeze({
  sm: "px-2",
  md: "px-4 py-[16px]",
  lg: "px-6 py-[32px]",
});
