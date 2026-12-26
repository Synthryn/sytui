import { extractSelection, withinBox } from "./text-selection-geometry.ts";
import type { TextSelectionFrame } from "./text-selection-frame.ts";
import type { TextSelectionSourceLookup } from "./text-selection-source.ts";
import type { TextSelectionPoint, TextSelectionRange } from "./text-selection-snapshot.ts";
import type { TextSelectionRuntime } from "./text-selection-state.ts";

const same = (left: TextSelectionPoint, right: TextSelectionPoint): boolean =>
  left.row === right.row && left.column === right.column;

/** The text of a scrolled selection, or `undefined` once the selection is another one. */
export function scrolledText(
  state: TextSelectionRuntime,
  selection: TextSelectionRange,
  source: TextSelectionSourceLookup | undefined,
): string | undefined {
  const scrolled = state.scrolled;
  if (scrolled === null) return undefined;
  if (
    !same(selection.anchor, scrolled.screen.anchor) ||
    !same(selection.extent, scrolled.screen.extent)
  )
    return undefined;
  const keys = [...scrolled.rows.keys()];
  const first = Math.min(...keys);
  const spans = keys
    .toSorted((left, right) => left - right)
    .flatMap((key) => scrolled.rows.get(key)?.map((span) => ({ ...span, row: key - first })) ?? []);
  const frame: TextSelectionFrame = {
    unicodeProfile: scrolled.unicodeProfile,
    columns: scrolled.columns,
    rows: Math.max(...keys) - first + 1,
    spans,
  };
  const shift = (point: TextSelectionPoint) => ({ column: point.column, row: point.row - first });
  const range = { anchor: shift(scrolled.anchor), extent: shift(scrolled.focus) };
  return extractSelection(frame, withinBox(frame, range, source), source);
}
