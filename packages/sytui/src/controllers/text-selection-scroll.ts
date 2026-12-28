import { normalizeFrame, type TextSelectionFrame } from "./text-selection-frame.ts";
import { nearestSelectable, selectionAt } from "./text-selection-geometry.ts";
import {
  commitTextSelection,
  type TextSelectionPoint,
  type TextSelectionRange,
} from "./text-selection-snapshot.ts";
import { readySelectionFrame, type TextSelectionRuntime } from "./text-selection-state.ts";

/** A scroll area's visible content box on screen, and how far it is scrolled. */
export interface TextSelectionScrollArea {
  readonly node: string;
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
  readonly offset: number;
  readonly max: number;
}

export interface TextSelectionScroller {
  /** The innermost area with rows to scroll under a cell. */
  at(point: TextSelectionPoint): TextSelectionScrollArea | null;
  area(node: string): TextSelectionScrollArea | null;
  scrollTo(node: string, offset: number): void;
}

/**
 * A drag that has scrolled its area. Its ends are kept in content rows, and every row the area has
 * shown is kept, so the copied text covers what has left the screen.
 */
export interface ScrolledSelection {
  readonly rows: Map<number, TextSelectionFrame["spans"][number][]>;
  readonly anchor: TextSelectionPoint;
  focus: TextSelectionPoint;
  /** The offset the current frame was drawn at. */
  offset: number;
  /** The offset asked for and not yet drawn. */
  asked: number;
  pending: TextSelectionFrame | null;
  /** The part on screen: the state's selection while this still applies to it. */
  screen: TextSelectionRange;
  readonly columns: number;
  readonly unicodeProfile: TextSelectionFrame["unicodeProfile"];
}

const MAX_STEP = 3;

/**
 * Scrolls the pressed area one step toward a pointer held outside it. False when there is nothing
 * left to do: the pointer is inside, the area is at its end, or the drag is over.
 */
export function stepSelectionScroll(
  state: TextSelectionRuntime,
  pointer: TextSelectionPoint,
): boolean {
  const scroller = state.scroller;
  if (state.disposed || !state.dragging || scroller === undefined || state.dragArea === null)
    return false;
  // A press that has not left its cell is a click, not a drag toward the edge.
  if (state.lastClick !== null) return false;
  installScrolledFrame(state);
  const frame = state.frame;
  const area = scroller.area(state.dragArea);
  if (frame === null || area === null) return false;
  const bottom = area.row + area.height;
  // A terminal cannot report a pointer past its own edge: its last row stands for it.
  const below = pointer.row >= bottom || (pointer.row === frame.rows - 1 && bottom === frame.rows);
  const above = pointer.row < area.row || (pointer.row === 0 && area.row === 0);
  if (!below && !above) return false;
  const distance = below ? pointer.row - bottom + 1 : area.row - pointer.row;
  const step = Math.min(Math.max(1, distance), MAX_STEP, area.height);
  const target = Math.min(area.max, Math.max(0, area.offset + (below ? step : -step)));
  if (state.scrolled !== null && state.scrolled.asked !== state.scrolled.offset) return true;
  if (target === area.offset) return false;
  state.scrolled ??= startScrolled(state, frame, area);
  if (state.scrolled === null) return false;
  state.scrolled.asked = target;
  scroller.scrollTo(area.node, target);
  return true;
}

/** A frame that arrives during a scrolled drag is read at the next step, when geometry matches it. */
export function holdScrolledFrame(
  state: TextSelectionRuntime,
  source: () => TextSelectionFrame | null,
): boolean {
  if (!state.dragging || state.scrolled === null) return false;
  // Read now: the source may not outlive the next commit.
  state.scrolled.pending = normalizeFrame(source());
  return true;
}

export function installScrolledFrame(state: TextSelectionRuntime): void {
  const scrolled = state.scrolled;
  if (scrolled === null || scrolled.pending === null || state.dragArea === null) return;
  const area = state.scroller?.area(state.dragArea);
  const frame = scrolled.pending;
  scrolled.pending = null;
  if (frame === null || area === undefined || area === null) return;
  state.frameSlot = readySelectionFrame(frame);
  scrolled.offset = area.offset;
  scrolled.asked = area.offset;
  keepRows(scrolled, frame, area);
  // The end stays on the edge the area scrolled toward.
  const down = scrolled.focus.row >= scrolled.anchor.row;
  moveScrolled(state, {
    column: down ? area.column + area.width - 1 : area.column,
    row: down ? area.row + area.height - 1 : area.row,
  });
}

/** Moves the free end of a scrolled drag to a screen cell, held inside the area. */
export function moveScrolled(state: TextSelectionRuntime, pointer: TextSelectionPoint): void {
  const scrolled = state.scrolled;
  const frame = state.frame;
  const area = state.dragArea === null ? null : (state.scroller?.area(state.dragArea) ?? null);
  if (scrolled === null || frame === null || area === null) return;
  const bottom = area.row + area.height - 1;
  let { column, row } = pointer;
  if (row > bottom) [column, row] = [area.column + area.width - 1, bottom];
  else if (row < area.row) [column, row] = [area.column, area.row];
  const reached = nearestSelectable(frame, { column, row });
  if (reached === null) return;
  const unit = selectionAt(frame, reached, "cell", state.wordPolicy);
  const start = scrolled.anchor;
  const forward =
    reached.row + scrolled.offset - area.row > start.row ||
    (reached.row + scrolled.offset - area.row === start.row && reached.column >= start.column);
  const end = forward ? unit.extent : unit.anchor;
  scrolled.focus = { column: end.column, row: end.row - area.row + scrolled.offset };
  scrolled.screen = Object.freeze({
    anchor: onScreen(scrolled.anchor, scrolled, area),
    extent: onScreen(scrolled.focus, scrolled, area),
  });
  state.selection = scrolled.screen;
  commitTextSelection(state);
}

function startScrolled(
  state: TextSelectionRuntime,
  frame: TextSelectionFrame,
  area: TextSelectionScrollArea,
): ScrolledSelection | null {
  const selection = state.selection;
  if (selection === null) return null;
  const toContent = (point: TextSelectionPoint) => ({
    column: point.column,
    row: point.row - area.row + area.offset,
  });
  const scrolled: ScrolledSelection = {
    rows: new Map(),
    anchor: toContent(selection.anchor),
    focus: toContent(selection.extent),
    offset: area.offset,
    asked: area.offset,
    pending: null,
    screen: selection,
    columns: frame.columns,
    unicodeProfile: frame.unicodeProfile,
  };
  keepRows(scrolled, frame, area);
  return scrolled;
}

function keepRows(
  scrolled: ScrolledSelection,
  frame: TextSelectionFrame,
  area: TextSelectionScrollArea,
): void {
  for (let row = area.row; row < area.row + area.height; row += 1) {
    scrolled.rows.set(
      row - area.row + area.offset,
      frame.spans.filter(
        (span) =>
          span.row === row && span.column >= area.column && span.column < area.column + area.width,
      ),
    );
  }
}

function onScreen(
  point: TextSelectionPoint,
  scrolled: ScrolledSelection,
  area: TextSelectionScrollArea,
): TextSelectionPoint {
  const row = point.row - scrolled.offset + area.row;
  if (row < area.row) return Object.freeze({ column: area.column, row: area.row });
  const bottom = area.row + area.height - 1;
  if (row > bottom) return Object.freeze({ column: area.column + area.width - 1, row: bottom });
  return Object.freeze({ column: point.column, row });
}
