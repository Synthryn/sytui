import {
  ansi16Drawn,
  ansi16Entry,
  colorForContrast,
  readableTextOn,
} from "../../core/style-contrast.ts";
import { cn } from "../../jsx/class-names.ts";
import { useDrawing, useFewColors, useNoColor } from "../../react/root-context.ts";
import { useThemeValues } from "../../theme-provider/theme-colors.ts";

/**
 * Cells in 16 colours, where the quiet fills (`secondary`, `muted`, `accent`, `hover`) round to the
 * entry of what is behind them: what such a fill says needs a second mark. Without colour the same
 * is so, but the brackets and cues of that case already stand.
 */
export function useLostFills(): boolean {
  const cells = useDrawing() === "cells";
  const few = useFewColors();
  const none = useNoColor();
  return cells && few && !none;
}

/** Hover and press where their fill is lost. Focus keeps a fill of a hue of its own. */
export const LOST_HOVER =
  "data-[hovered]:underline data-[pressed]:underline data-[pressed]:font-bold";

/**
 * A selected row whose own fill is lost takes the border's colour across its whole box. The border
 * is drawn in the sixteen's grey, on which black reads; the text of a disabled row is white.
 */
export const SIXTEEN_SELECTED_FILL =
  "data-[selected]:bg-border data-[selected]:text-black data-[selected]:**:data-[slot=description]:text-black data-[selected]:data-[hovered]:bg-border data-[selected]:data-[hovered]:text-black data-[selected]:data-[pressed]:bg-border data-[selected]:data-[pressed]:text-black data-[selected]:data-[disabled]:text-white data-[selected]:data-[disabled]:**:data-[slot=description]:text-white";

/** The chip of inline code where the fill of its own is lost. */
export const SIXTEEN_CODE_FILL = "bg-border text-black";

/**
 * Focus keeps its fill on a selected row, and a line tells that row from the others. The theme's
 * ring may be drawn as blue or as yellow, so black or white is picked by the entry `color` is.
 */
export function selectedFocusFill(ring: "ring" | "sidebar-ring", color: string): string {
  const drawn = ansi16Drawn(color);
  const picked = drawn === null ? null : readableTextOn(drawn);
  const text = picked === null ? "ring-foreground" : picked === "#000000" ? "black" : "white";
  const focused = "data-[selected]:data-[focus-visible]";
  const hovered = "data-[selected]:data-[hovered]:data-[focus-visible]";
  return `${focused}:bg-${ring} ${focused}:text-${text} ${focused}:**:data-[slot=description]:text-${text} ${focused}:underline ${hovered}:bg-${ring} ${hovered}:text-${text}`;
}

/** A selection fill and the surfaces that rows with it stand on. */
const SELECTIONS = {
  page: ["--color-accent", "--color-background", "--color-card", "--color-popover"],
  sidebar: ["--color-sidebar-accent", "--color-sidebar"],
} as const;

/** Whether the theme's selection fill is the entry of a surface behind it, or cannot be told. */
function fallen(values: string): boolean {
  const [fill, ...surfaces] = values.split("\n").map((value) => {
    const color = colorForContrast(value);
    return color === null ? null : ansi16Entry(color);
  });
  return fill === null || fill === undefined || surfaces.includes(fill);
}

/** The focus colour of a set of rows. */
const RINGS = {
  page: ["ring", ["--color-ring"]],
  sidebar: ["sidebar-ring", ["--color-sidebar-ring"]],
} as const;

/** The classes that mark the states of a row where their fills are lost; empty elsewhere. */
export function useRowMarks(selection: keyof typeof SELECTIONS = "page"): string {
  const lost = useLostFills();
  const values = useThemeValues(SELECTIONS[selection]);
  const [ring, names] = RINGS[selection];
  const color = useThemeValues(names);
  if (!lost) return "";
  if (!fallen(values)) return LOST_HOVER;
  return `${LOST_HOVER} ${SIXTEEN_SELECTED_FILL} ${selectedFocusFill(ring, color)}`;
}

/** A row's classes: `base`, and the marks of `useRowMarks`. */
export function useRowClassName(base: string): string {
  const marks = useRowMarks();
  return marks === "" ? base : cn(base, marks);
}
