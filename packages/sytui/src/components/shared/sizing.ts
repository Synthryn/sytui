/**
 * The one sizing scale of every control. A control has a visible size (`sm`, `md`, `lg`) and a
 * hit target that is never smaller than 48 by 48 CSS px; both resolve to whole cells from the
 * measured cell size, so they follow the terminal's font on the pixel route and a plain cell grid
 * on the cell route.
 *
 * | size | visible height | use |
 * |---|---|---|
 * | `sm` | one row | dense rows: a quiet icon button, a compact field in a toolbar |
 * | `md` | three rows (the default) | fields, selects and buttons in one row share this height |
 * | `lg` | five rows | a prominent field or call to action |
 *
 * The hit target is {@link HIT_TARGET}: WCAG 2.2 asks 24 CSS px at AA (2.5.8) and 44 at AAA
 * (2.5.5), Material asks 48; SyTUI follows the 48 px guideline. A quiet `sm` control draws only
 * its glyph (and a highlight on hover and press) inside that box, so the visible control stays
 * small while the pointer target does not. Pointer hit-testing uses the layout box, so the extra
 * area is a transparent padding of the control, not a separate region.
 */
import { createContext, useContext } from "react";

export type ControlSize = "sm" | "md" | "lg";

/**
 * A box at least 48 by 48 CSS px whose content is centred on the cross axis (a glyph-only control adds `justify-center`). `0.49ch` rounds the pixel size up to
 * whole cells rather than to the nearest one, so even a tall cell (a 37 px row) never leaves the
 * target under 48 px; the glyph stays centred inside it.
 */
export const HIT_TARGET = "items-center min-h-[calc(48px+0.49ch)] min-w-[calc(48px+0.49ch)]";

/** The height half of {@link HIT_TARGET}, for a row whose label already gives it width: a tag, a menu item, a tree row. */
export const HIT_TARGET_HEIGHT = "items-center min-h-[calc(48px+0.49ch)]";

/** Padding of the visible box of a control that holds its text itself; vertical padding comes in whole rows. */
export const CONTROL_PADDING: Readonly<Record<ControlSize, string>> = Object.freeze({
  sm: "px-2",
  md: "px-4 py-[16px]",
  lg: "px-6 py-[32px]",
});

/** The width half of {@link HIT_TARGET}: the target of a row in a windowed collection, whose rows keep the one-row height the virtualizer lays out. */
export const HIT_TARGET_WIDTH = "items-center min-w-[calc(48px+0.49ch)]";

/**
 * How far a control's hit target reaches. `"full"` is 48 by 48 px; `"width"` is 48 px wide and as
 * tall as the row, set by the collections that window their rows (`Tree`, `Table`, `GridList`),
 * whose row height must stay the one the virtualizer assumes.
 */
export const HitTargetContext = createContext<"full" | "width">("full");

/** The classes giving a glyph-only control its hit target (`glyph`) or a labelled one its height (`row`) in the current collection. */
export function useHitTarget(): { readonly glyph: string; readonly row: string } {
  const reach = useContext(HitTargetContext);
  return reach === "full"
    ? { glyph: HIT_TARGET, row: HIT_TARGET_HEIGHT }
    : { glyph: HIT_TARGET_WIDTH, row: "" };
}
