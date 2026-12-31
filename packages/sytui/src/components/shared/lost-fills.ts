import { useDrawing, useFewColors, useNoColor } from "../../react/root-context.ts";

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
 * The states of a row where its fills are lost: a selected one is inverted, as without colour, but
 * not under the focus fill, and a focused one is underlined, or in a light theme its black fill
 * would read as the selected row's.
 */
const LOST_ROW = `${LOST_HOVER} data-[selected]:inverse data-[focus-visible]:underline data-[selected]:data-[focus-visible]:[text-inverse:normal]`;

/** A row's classes: `base`, and the marks of its states where their fills are lost. */
export function useRowClassName(base: string): string {
  return useLostFills() ? `${base} ${LOST_ROW}` : base;
}
