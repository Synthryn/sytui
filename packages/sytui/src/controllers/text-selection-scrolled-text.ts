import { extractLayers } from "./text-selection-extract.ts";
import { startOfDrag } from "./text-selection-follow.ts";
import { withinBox } from "./text-selection-geometry.ts";
import { asLayers, type KeptRow } from "./text-selection-rows.ts";
import type { ScrolledSelection } from "./text-selection-scroll.ts";
import type { TextSelectionPoint, TextSelectionRange } from "./text-selection-snapshot.ts";

const same = (left: TextSelectionPoint, right: TextSelectionPoint): boolean =>
  left.row === right.row && left.column === right.column;

/** Whether `selection` is the part on screen of the scrolled one, and not another one made since. */
export const isScrolled = (
  scrolled: ScrolledSelection | null,
  selection: TextSelectionRange,
): scrolled is ScrolledSelection =>
  scrolled !== null &&
  same(selection.anchor, scrolled.screen.anchor) &&
  same(selection.extent, scrolled.screen.extent);

/** All rows of a scrolled selection in reading order, and where in them it starts and ends. */
export function wholeSelection(
  scrolled: ScrolledSelection,
): Readonly<{ rows: readonly KeptRow[]; range: TextSelectionRange }> {
  const { view, away, side, anchor, focus, columns } = scrolled;
  const rows = side === "below" ? [...view, ...away] : [...away, ...view];
  const first = side === "below" ? 0 : away.length;
  const shown = view.indexOf(focus.row);
  // Without text on screen to end on, the selection ends at the edge it was held at.
  const extent =
    shown >= 0
      ? { column: focus.column, row: first + shown }
      : side === "below"
        ? { column: 0, row: 0 }
        : { column: columns - 1, row: rows.length - 1 };
  const at = { above: 0, below: rows.length - 1, view: view.indexOf(anchor.row) }[side];
  return { rows, range: { anchor: startOfDrag(anchor, at, extent, rows.length).start, extent } };
}

/** The text `range` has in `rows`, which are drawn as in the frame that `like` is of. */
export function textOfRows(
  rows: readonly KeptRow[],
  range: TextSelectionRange,
  like: Pick<ScrolledSelection, "columns" | "unicodeProfile">,
): string {
  const { layers, lookup } = asLayers(rows, like);
  // The pointer was held past the area or over its text: only where the drag began can be in a box.
  return extractLayers(layers, withinBox(layers.page, range, lookup), lookup, [range.anchor]);
}

/** The text of a scrolled selection, with all that has left the screen. */
export function scrolledText(scrolled: ScrolledSelection): string {
  const { rows, range } = wholeSelection(scrolled);
  return textOfRows(rows, range, scrolled);
}
