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
 * | list row | one row | `ListBoxItem`, `MenuItem`, options of a select or autocomplete; the 48 px target is hit slop |
 * | chip | 48 px | a `Tag` or tab: {@link HIT_TARGET_HEIGHT} |
 *
 * The hit target is {@link HIT_SLOP}: WCAG 2.2 asks 24 CSS px at AA (2.5.8) and 44 at AAA
 * (2.5.5), Material asks 48; SyTUI follows the 48 px guideline. A control that draws less (a
 * glyph-only quiet `sm` button, a checkbox, a radio, a switch) keeps its small visible size and
 * reaches the pointer through the engine's hit slop, not through transparent layout padding.
 */
export type ControlSize = "sm" | "md" | "lg";

/**
 * The pointer target of a control that draws less than 48 by 48 CSS px, as a `hitSlop` prop: the
 * engine grows the control's hit area to the whole cells covering it (6 by 3 cells at the 8 by 16
 * reference cell of the cell route, the measured cell size on the pixel route), clipped to the
 * parent's visible rectangle. The layout and the drawing do not change, and a neighbour's own
 * visible bounds still win the click.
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
