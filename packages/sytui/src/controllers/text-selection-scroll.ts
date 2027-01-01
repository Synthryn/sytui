import { normalizeFrame, type TextSelectionFrame } from "./text-selection-frame.ts";
import { comparePoint, nearestSelectable, selectionAt } from "./text-selection-geometry.ts";
import {
  commitTextSelection,
  type TextSelectionPoint,
  type TextSelectionRange,
} from "./text-selection-snapshot.ts";
import { anchorOfGap, reachedFromGap } from "./text-selection-gap.ts";
import {
  followRows,
  MAX_KEPT_ROWS,
  startOfDrag,
  type FollowedRows,
} from "./text-selection-follow.ts";
import { noProgress, PATIENCE, type HeldFrame } from "./text-selection-progress.ts";
import { layersInside, readSources, rowsInside, type KeptRow } from "./text-selection-rows.ts";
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
  /** The innermost area with rows to scroll that has a cell in its box, border and padding included. */
  at(point: TextSelectionPoint): TextSelectionScrollArea | null;
  area(node: string): TextSelectionScrollArea | null;
  /** Scrolls by rows from wherever the next frame finds the area: what it holds can move meanwhile. */
  scrollBy(node: string, rows: number): void;
}

/**
 * A drag held past the edge of its scroll area. The rows it covers are kept as they were drawn,
 * because the text they came from can change, move or be unmounted once it has left the screen.
 * They are told apart by their text, never by the scroll offset: content above can change height.
 */
export interface ScrolledSelection extends FollowedRows {
  readonly focus: Readonly<{ row: KeptRow; column: number }>;
  /** The part on screen: the state's selection while this still applies to it. */
  readonly screen: TextSelectionRange;
  readonly columns: number;
  readonly unicodeProfile: TextSelectionFrame["unicodeProfile"];
}

const MAX_STEP = 3;

/** Which edge of the area the pointer is held past: 1 for the lower, -1 for the upper, else 0. */
function edgeAt(
  pointer: TextSelectionPoint,
  area: TextSelectionScrollArea,
  frame: TextSelectionFrame,
): -1 | 0 | 1 {
  const bottom = area.row + area.height;
  // A terminal cannot report a pointer past its own edge: its last row stands for it.
  if (pointer.row >= bottom || (pointer.row === frame.rows - 1 && bottom === frame.rows)) return 1;
  return pointer.row < area.row || (pointer.row === 0 && area.row === 0) ? -1 : 0;
}

/**
 * Scrolls the pressed area one step toward a pointer held outside it. False when the drag is over
 * or never left the area; at the end of the area it stays true, for more can arrive there.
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
  const edge = edgeAt(pointer, area, frame);
  if (state.scrolled === null) {
    if (edge === 0 || area.max === 0) return false;
    state.scrolled = startScrolled(state, frame, area);
    if (state.scrolled === null) return false;
  }
  const { progress, scrolled } = state;
  if (progress.patience > 0) {
    progress.patience -= 1;
    return true;
  }
  const full = scrolled.away.length >= MAX_KEPT_ROWS;
  if (edge === 0 || (full && (scrolled.side === "above") === edge > 0)) return true;
  const bottom = area.row + area.height;
  const distance = edge > 0 ? pointer.row - bottom + 1 : area.row - pointer.row;
  // A row that stays in view shows how far the content moved.
  const step = Math.min(Math.max(1, distance), MAX_STEP, Math.max(1, scrolled.view.length - 1));
  const rows = Math.min(area.max, Math.max(0, area.offset + edge * step)) - area.offset;
  if (rows === 0) return true;
  progress.asked = rows;
  progress.patience = PATIENCE;
  scroller.scrollBy(area.node, rows);
  return true;
}

/** Keeps every frame of a scrolled drag until the geometry that belongs to it is known. */
export function holdScrolledFrame(
  state: TextSelectionRuntime,
  source: () => TextSelectionFrame | null,
): boolean {
  if (!state.dragging || state.scrolled === null) return false;
  placeHeldFrame(state);
  // Read now: the source may not outlive the next commit.
  const frame = normalizeFrame(source());
  const { progress } = state;
  if (frame !== null) progress.sources = readSources(frame, state.source, progress.sources);
  progress.frames.push({ frame, sources: progress.sources, area: null });
  return true;
}

/** Gives the last held frame the geometry of its commit, which is accepted after it is delivered. */
function placeHeldFrame(state: TextSelectionRuntime): void {
  const last = state.progress.frames.at(-1);
  if (last !== undefined && state.dragArea !== null)
    last.area ??= state.scroller?.area(state.dragArea) ?? null;
}

export function installScrolledFrame(state: TextSelectionRuntime): void {
  const { progress } = state;
  if (state.scrolled === null) return;
  placeHeldFrame(state);
  const held = progress.frames.splice(0);
  let shown = false;
  for (const next of held) shown = follow(state, next, false) || shown;
  // Rows that never came back were jumped over: the drag goes on from what is shown now.
  if (progress.strange !== null && progress.patience === 0)
    shown = follow(state, progress.strange, true) || shown;
  if (!shown || state.dragPointer === null) return;
  const area = state.dragArea === null ? null : state.scroller?.area(state.dragArea);
  const frame = state.frame;
  if (area === null || area === undefined || frame === null) return;
  // The end stays on the edge the area scrolls toward.
  const edge = edgeAt(state.dragPointer, area, frame);
  moveScrolled(
    state,
    edge === 0
      ? state.dragPointer
      : { ...state.dragPointer, row: edge > 0 ? area.row + area.height : area.row - 1 },
  );
}

/** Takes one frame into the kept rows; false when it shares none with them, unless it `must` be one. */
function follow(state: TextSelectionRuntime, held: HeldFrame, must: boolean): boolean {
  const { progress, scrolled } = state;
  const { frame, area } = held;
  if (scrolled === null || frame === null || area === null) return false;
  const shown = rowsInside(frame, area, held.sources);
  const went = progress.asked === 0 ? area.offset - progress.offset : progress.asked;
  const next = followRows(scrolled, shown, progress.asked, must ? went : undefined);
  if (next === null) {
    if (progress.strange === null) progress.patience = PATIENCE;
    progress.strange = held;
    return false;
  }
  progress.strange = null;
  progress.offset = area.offset;
  if (next.moved !== 0 && next.moved > 0 === progress.asked > 0) {
    progress.asked = 0;
    progress.patience = 0;
  }
  state.scrolled = { ...scrolled, ...next.rows };
  state.frameSlot = readySelectionFrame(frame);
  return true;
}

/** Moves the free end of a scrolled drag to a screen cell, held inside the area. */
export function moveScrolled(state: TextSelectionRuntime, pointer: TextSelectionPoint): void {
  const scrolled = state.scrolled;
  const frame = state.frame;
  const area = state.dragArea === null ? null : (state.scroller?.area(state.dragArea) ?? null);
  if (scrolled === null || frame === null || area === null) return;
  const top = area.row + scrolled.pinned.length;
  const bottom = top + scrolled.view.length - 1;
  const { anchor, side } = scrolled;
  // A drag from the border beside a row has that row's text on one side only.
  const { gap: beside = area.column } = anchor;
  let { column, row } = pointer;
  if (row > bottom) [column, row] = [Math.max(area.column + area.width - 1, beside), bottom];
  else if (row < top) [column, row] = [Math.min(area.column, beside), top];
  // A pointer over a box that covers the text reaches the text under it.
  const { page } = layersInside(frame, area, state.progress.sources);
  const anchorRow = side === "view" ? top + scrolled.view.indexOf(anchor.row) : top;
  let reached: TextSelectionPoint | null;
  if (anchor.gap === undefined) reached = nearestSelectable(page, { column, row });
  else {
    const gap = { column: anchor.gap, row: anchorRow };
    const down = side === "above" || (side === "view" && comparePoint({ column, row }, gap) > 0);
    const box = { ...area, row: top, height: scrolled.view.length };
    reached = reachedFromGap(page, { column, row }, down ? 1 : -1, box);
    // Turned back to where it began, the drag has passed no text.
    const isEmpty = reached === null || comparePoint(reached, gap) > 0 !== down;
    state.active = side !== "view" || !isEmpty;
    state.focused = state.active;
    if (!state.active) {
      state.selection = null;
      commitTextSelection(state);
      return;
    }
    reached ??= { column, row };
  }
  const focusRow = reached === null ? undefined : scrolled.view[reached.row - top];
  if (reached === null || focusRow === undefined) return;
  const unit = selectionAt(page, reached, "cell", state.wordPolicy);
  const inView = { column: reached.column, row: reached.row - top };
  const begun = startOfDrag(anchor, anchorRow - top, inView, scrolled.view.length);
  const forward = side === "above" || (side === "view" && begun.forward);
  const end = forward ? unit.extent : unit.anchor;
  const edges = {
    above: { column: area.column, row: top },
    below: { column: area.column + area.width - 1, row: bottom },
    view: { ...begun.start, row: begun.start.row + top },
  };
  const screen = Object.freeze({
    anchor: Object.freeze(edges[side]),
    extent: Object.freeze({ column: end.column, row: end.row }),
  });
  state.scrolled = {
    ...scrolled,
    focus: { row: focusRow, column: end.column },
    screen,
  };
  state.selection = screen;
  commitTextSelection(state);
}

function startScrolled(
  state: TextSelectionRuntime,
  frame: TextSelectionFrame,
  area: TextSelectionScrollArea,
): ScrolledSelection | null {
  const { dragGap, dragRange } = state;
  const { sources } = state.progress;
  const view = rowsInside(frame, area, sources);
  const rows = {
    pinned: [],
    footer: [],
    view,
    away: [],
    side: "view" as const,
    columns: frame.columns,
    unicodeProfile: frame.unicodeProfile,
  };
  if (dragGap !== null) {
    const anchor = anchorOfGap(frame, dragGap, area, view);
    if (anchor === null) return null;
    const { point } = dragGap;
    // Without text on the way yet, the rows that scroll in bring it.
    const screen = state.selection ?? { anchor: point, extent: point };
    const focus = {
      row: view[screen.extent.row - area.row] ?? anchor.row,
      column: screen.extent.column,
    };
    state.progress = { ...noProgress(sources), offset: area.offset };
    return { ...rows, anchor, focus, screen };
  }
  const { selection } = state;
  if (selection === null) return null;
  const pressed = dragRange?.anchor ?? selection.anchor;
  const base = selectionAt(frame, pressed, state.granularity, state.wordPolicy);
  const row = view[pressed.row - area.row];
  const focus = view[selection.extent.row - area.row];
  if (row === undefined || focus === undefined) return null;
  state.progress = { ...noProgress(sources), offset: area.offset };
  return {
    ...rows,
    anchor: { row, from: base.anchor, to: base.extent },
    focus: { row: focus, column: selection.extent.column },
    screen: selection,
  };
}
