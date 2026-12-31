import { ansi16Entry, colorForContrast } from "../../core/style-contrast.ts";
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
 * A selected row whose own fill is lost takes the border's colour across its whole box. Focus keeps
 * its fill, and a line tells a selected row under it from the others.
 */
const SELECTED_FILL =
  "data-[selected]:bg-border data-[selected]:data-[hovered]:bg-border data-[selected]:data-[pressed]:bg-border data-[selected]:data-[focus-visible]:bg-ring data-[selected]:data-[hovered]:data-[focus-visible]:bg-ring data-[selected]:data-[focus-visible]:underline";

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

/** The classes that mark the states of a row where their fills are lost; empty elsewhere. */
export function useRowMarks(selection: keyof typeof SELECTIONS = "page"): string {
  const lost = useLostFills();
  const values = useThemeValues(SELECTIONS[selection]);
  if (!lost) return "";
  return fallen(values) ? `${LOST_HOVER} ${SELECTED_FILL}` : LOST_HOVER;
}

/** A row's classes: `base`, and the marks of `useRowMarks`. */
export function useRowClassName(base: string): string {
  const marks = useRowMarks();
  return marks === "" ? base : cn(base, marks);
}
