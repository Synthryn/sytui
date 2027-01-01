import {
  comparePoint,
  selectionBetween,
  selectionRow,
  unitAt,
  type SelectionUnit,
} from "./text-selection-geometry.ts";
import type { DragAnchor } from "./text-selection-follow.ts";
import type { KeptRow } from "./text-selection-rows.ts";
import type { TextInputWordPolicy } from "./text-input-navigation.ts";
import type { TextSelectionFrame } from "./text-selection-frame.ts";
import type {
  TextSelectionBox,
  TextSelectionPoint,
  TextSelectionRange,
} from "./text-selection-snapshot.ts";

/** Where a drag started that was pressed between selectable texts, and the boxes around it. */
export interface SelectionGap {
  readonly point: TextSelectionPoint;
  /** Innermost first: the text next to the pointer in its own box comes before any other. */
  readonly boxes: readonly TextSelectionBox[];
}

/** The text beside a gap on one side, and how many boxes out it was found. */
interface Neighbour {
  readonly point: TextSelectionPoint;
  readonly depth: number;
}

/** The row that text taller than one row is kept under, where it stands beside the point. */
function textRow(frame: TextSelectionFrame, { row }: TextSelectionPoint): number {
  const tall = frame.spans.find(
    (span) => span.selectable !== false && span.row < row && row < span.row + (span.rows ?? 1),
  );
  return tall?.row ?? row;
}

const startOf = ({ column, row }: SelectionUnit): TextSelectionPoint =>
  Object.freeze({ column, row });

/** The last selectable text before the point (`-1`) or the first after it (`1`), row by row. */
function beside(
  frame: TextSelectionFrame,
  point: TextSelectionPoint,
  side: -1 | 1,
  box?: TextSelectionBox,
): TextSelectionPoint | null {
  const [left, right] =
    box === undefined ? [0, frame.columns] : [box.column, box.column + box.width];
  const [top, bottom] = box === undefined ? [0, frame.rows] : [box.row, box.row + box.height];
  const pressed = textRow(frame, point);
  for (let row = pressed; row >= 0 && row < frame.rows; row += side) {
    if (side < 0 ? row < top : row >= bottom) return null;
    const isBeside = ({ unit }: { readonly unit: SelectionUnit }): boolean =>
      unit.selectable &&
      unit.column >= left &&
      unit.column < right &&
      (row !== pressed || (unit.column - point.column) * side > 0);
    const { units } = selectionRow(frame, row);
    const found = side < 0 ? units.findLast(isBeside) : units.find(isBeside);
    if (found !== undefined) return startOf(found.unit);
  }
  return null;
}

function neighbour(frame: TextSelectionFrame, gap: SelectionGap, side: -1 | 1): Neighbour | null {
  for (const [depth, box] of gap.boxes.entries()) {
    const point = beside(frame, gap.point, side, box);
    if (point !== null) return { point, depth };
  }
  return null;
}

/** Whether any selectable text in the boxes is shown. */
export function hasTextAround(frame: TextSelectionFrame, gap: SelectionGap): boolean {
  return neighbour(frame, gap, -1) !== null || neighbour(frame, gap, 1) !== null;
}

/**
 * The text a double or triple click between texts selects, as in a browser. Before a line that is
 * its first word; above all text the first word and below it the last; past the end of a line a
 * triple click takes the line. Anywhere else there is no word.
 */
export function clickedFromGap(
  frame: TextSelectionFrame,
  gap: SelectionGap,
  granularity: "word" | "line",
): TextSelectionPoint | null {
  const before = neighbour(frame, gap, -1);
  const after = neighbour(frame, gap, 1);
  if (before === null || after === null) return (before ?? after)?.point ?? null;
  const row = textRow(frame, gap.point);
  // Text in a box further out is not on the line, although it is on the row.
  const isBefore = before.point.row === row && before.depth <= after.depth;
  const isAfter = after.point.row === row && after.depth <= before.depth;
  if (isBefore) return granularity === "line" ? before.point : null;
  return isAfter ? after.point : null;
}

/** The text a drag to the pointer ends on, going down (`1`) or up (`-1`): under it or the last it passed. */
export function reachedFromGap(
  frame: TextSelectionFrame,
  pointer: TextSelectionPoint,
  side: -1 | 1,
  box?: TextSelectionBox,
): TextSelectionPoint | null {
  const under = unitAt(selectionRow(frame, pointer.row).units, pointer.column)?.unit;
  return under?.selectable === true
    ? startOf(under)
    : beside(frame, pointer, side === 1 ? -1 : 1, box);
}

/** The start of a drag from a gap in a scroll area, as the rows of the area keep it. */
export function anchorOfGap(
  frame: TextSelectionFrame,
  gap: SelectionGap,
  area: TextSelectionBox,
  view: readonly KeptRow[],
): DragAnchor | null {
  const onRow = textRow(frame, gap.point);
  const last = area.row + area.height - 1;
  const pressed = Math.min(last, Math.max(area.row, onRow));
  // The border above is before the first row and the one below after the last.
  let { column } = gap.point;
  if (onRow < pressed) column = Math.max(0, area.column - 1);
  else if (onRow > pressed) column = Math.min(frame.columns - 1, area.column + area.width);
  const row = view[pressed - area.row];
  if (row === undefined) return null;
  const edge = (side: -1 | 1): DragAnchor["from"] => {
    const point = neighbour(frame, gap, side)?.point;
    const isInside =
      point !== undefined &&
      point.row >= area.row &&
      point.row < area.row + area.height &&
      point.column >= area.column &&
      point.column < area.column + area.width;
    if (!isInside) return { column };
    const below = point.row - pressed;
    return { column: point.column, ...(below === 0 ? {} : { below }) };
  };
  return { row, from: edge(1), to: edge(-1), gap: column };
}

/** What a drag from a gap to the pointer selects: whole texts between the two, null for none. */
export function selectionFromGap(
  frame: TextSelectionFrame,
  gap: SelectionGap,
  pointer: TextSelectionPoint,
  policy: TextInputWordPolicy,
): TextSelectionRange | null {
  const from = { column: gap.point.column, row: textRow(frame, gap.point) };
  const to = { column: pointer.column, row: textRow(frame, pointer) };
  const side = comparePoint(to, from) > 0 ? 1 : -1;
  const reached = reachedFromGap(frame, pointer, side);
  if (reached === null || comparePoint(reached, from) * side <= 0) return null;
  for (const box of [...gap.boxes, undefined]) {
    const start = beside(frame, gap.point, side, box);
    if (start !== null && comparePoint(reached, start) * side >= 0)
      return selectionBetween(frame, start, reached, "cell", policy);
  }
  return null;
}
