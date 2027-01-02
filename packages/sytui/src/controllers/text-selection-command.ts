import { normalizeFrame, type TextSelectionFrame } from "./text-selection-frame.ts";
import { MULTI_CLICK_MS } from "./shared.ts";
import { overColumn } from "../core/pointer-column.ts";
import {
  adjacentPoint,
  firstPoint,
  firstPointOnRow,
  lastPoint,
  lastPointOnRow,
  selectionAt,
  selectionBetween,
  selectionRow,
  unitAt,
  withinBox,
} from "./text-selection-geometry.ts";
import { extractSelection, type SelectionEnds } from "./text-selection-extract.ts";
import { clickedFromGap, hasTextAround, selectionFromGap } from "./text-selection-gap.ts";
import { readSources } from "./text-selection-rows.ts";
import { noProgress } from "./text-selection-progress.ts";
import {
  endDrag,
  holdScrolledFrame,
  installScrolledFrame,
  moveScrolled,
} from "./text-selection-scroll.ts";
import {
  commitTextSelection,
  createTextSelectionSnapshot,
  type TextSelectionDispatch,
  type TextSelectionGranularity,
  type TextSelectionKeyboardInput,
  type TextSelectionPoint,
  type TextSelectionPointerInput,
  type TextSelectionRange,
  type TextSelectionSnapshot,
} from "./text-selection-snapshot.ts";
import {
  lazySelectionFrame,
  readySelectionFrame,
  type TextSelectionRuntime,
} from "./text-selection-state.ts";
import type { TextSelectionSourceLookup } from "./text-selection-source.ts";
import {
  checkedPoint,
  normalizeGranularity,
  normalizeSelection,
  validPointer,
} from "./text-selection-validation.ts";

export function focusTextSelection(state: TextSelectionRuntime): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  if (state.active && state.focused) return createTextSelectionSnapshot(state);
  state.active = true;
  state.focused = true;
  return commitTextSelection(state);
}

export function blurTextSelection(state: TextSelectionRuntime): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  if (!state.active && !state.focused && !state.dragging) {
    return createTextSelectionSnapshot(state);
  }
  state.active = false;
  state.focused = false;
  state.dragAnchor = null;
  state.dragRange = null;
  state.dragging = false;
  return commitTextSelection(state);
}

export function activateTextSelection(state: TextSelectionRuntime): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  if (state.active) return createTextSelectionSnapshot(state);
  state.active = true;
  return commitTextSelection(state);
}

export function deactivateTextSelection(state: TextSelectionRuntime): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  if (!state.active && !state.focused) return createTextSelectionSnapshot(state);
  state.active = false;
  state.focused = false;
  state.dragAnchor = null;
  state.dragRange = null;
  state.dragging = false;
  return commitTextSelection(state);
}

export function setTextSelectionFrame(
  state: TextSelectionRuntime,
  frame: TextSelectionFrame | null,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  const normalized = normalizeFrame(frame);
  const marked = markedText(state);
  state.frameSlot = readySelectionFrame(normalized);
  state.selection = normalizeSelection(state.selection, normalized);
  // The text scrolled or changed away: keeping the screen cells would mark something else.
  if (marked !== null && markedText(state) !== marked) state.selection = null;
  if (state.selection === null) state.scrolled = null;
  state.dragAnchor = null;
  state.dragRange = null;
  state.dragging = false;
  return commitTextSelection(state);
}

/** What a finished selection covers on the current frame. */
function markedText(state: TextSelectionRuntime): string | null {
  const frame = state.selection === null || state.dragging ? null : state.frameSlot.read();
  if (frame === null || state.selection === null) return null;
  const selection = withinBox(frame, state.selection, state.source);
  return extractSelection(frame, selection, state.source, state.ends);
}

/** The ends of a selection that now reaches `point`: whole lines do not tell by their range. */
function endsAt(state: TextSelectionRuntime, point: TextSelectionPoint): SelectionEnds | undefined {
  if (state.granularity !== "line") return undefined;
  const { ends = [], selection } = state;
  return [(ends === "all" ? undefined : ends[0]) ?? selection?.anchor ?? point, point];
}

/**
 * Installs the next frame without reading it. A selection must be re-validated against the new
 * frame, so only an idle selection defers; the frame materializes when something reads it.
 */
export function setTextSelectionFrameSource(
  state: TextSelectionRuntime,
  source: () => TextSelectionFrame | null,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  if (holdScrolledFrame(state, source)) return createTextSelectionSnapshot(state);
  if (state.selection !== null) return setTextSelectionFrame(state, source());
  state.frameSlot = lazySelectionFrame(source);
  state.dragAnchor = null;
  state.dragRange = null;
  state.dragging = false;
  return commitTextSelection(state);
}

/** Copied text is rebuilt from what `source` says each text node was given. */
export function setTextSelectionSource(
  state: TextSelectionRuntime,
  source: TextSelectionSourceLookup | undefined,
): void {
  state.source = source;
}

export function setTextSelectionGranularity(
  state: TextSelectionRuntime,
  granularity: TextSelectionGranularity,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  const normalized = normalizeGranularity(granularity);
  if (normalized === state.granularity) return createTextSelectionSnapshot(state);
  state.granularity = normalized;
  return commitTextSelection(state);
}

export function setTextSelection(
  state: TextSelectionRuntime,
  selection: TextSelectionRange | null,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  state.selection = normalizeSelection(selection, state.frame);
  state.ends = undefined;
  state.clicked = false;
  state.scrolled = null;
  state.dragAnchor = null;
  state.dragRange = null;
  state.dragging = false;
  if (state.selection !== null) state.active = true;
  return commitTextSelection(state);
}

export function clearTextSelection(state: TextSelectionRuntime): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  if (state.selection === null && !state.dragging && !state.active && !state.focused) {
    return createTextSelectionSnapshot(state);
  }
  state.selection = null;
  state.scrolled = null;
  state.dragAnchor = null;
  state.dragRange = null;
  state.dragging = false;
  state.active = false;
  state.focused = false;
  return commitTextSelection(state);
}

export function copyTextSelection(state: TextSelectionRuntime): string {
  return createTextSelectionSnapshot(state).selectedText;
}

export function selectTextSelection(
  state: TextSelectionRuntime,
  point: TextSelectionPoint,
  granularity = state.granularity,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  const checked = checkedPoint(point, state.frame);
  if (state.frame === null || checked === null) return createTextSelectionSnapshot(state);
  state.granularity = normalizeGranularity(granularity);
  const clickedUnit = unitAt(selectionRow(state.frame, checked.row).units, checked.column);
  if (clickedUnit === undefined || !clickedUnit.unit.selectable) {
    return createTextSelectionSnapshot(state);
  }
  state.ends = state.granularity === "line" ? [checked, checked] : undefined;
  state.selection = selectionAt(state.frame, checked, state.granularity, state.wordPolicy);
  state.clicked = false;
  state.dragAnchor = state.selection.anchor;
  state.dragRange = state.selection;
  state.dragging = false;
  state.active = true;
  return commitTextSelection(state);
}

export function extendTextSelection(
  state: TextSelectionRuntime,
  point: TextSelectionPoint,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  const checked = checkedPoint(point, state.frame);
  if (state.frame === null || checked === null) return createTextSelectionSnapshot(state);
  const anchor = state.selection?.anchor ?? checked;
  state.clicked = false;
  state.ends = endsAt(state, checked);
  state.selection = selectionBetween(
    state.frame,
    anchor,
    checked,
    state.granularity,
    state.wordPolicy,
  );
  state.active = true;
  return commitTextSelection(state);
}

export function dispatchTextSelectionPointer(
  state: TextSelectionRuntime,
  input: TextSelectionPointerInput,
): TextSelectionDispatch {
  const before = createTextSelectionSnapshot(state);
  if (state.disposed) return Object.freeze({ handled: false, changed: false, snapshot: before });
  // Idle wheel, move and release change nothing and must not materialize a lazy frame.
  const idleAction =
    input.action === "move" || input.action === "release" || input.action === undefined;
  if (input.action === "wheel" || (idleAction && !state.dragging)) {
    return Object.freeze({ handled: false, changed: false, snapshot: before });
  }
  const after = pointerTextSelection(state, input);
  const action = input.action ?? "release";
  const point = pointerPoint(input, state.frame);
  const selectablePoint =
    point !== null &&
    state.frame !== null &&
    unitAt(selectionRow(state.frame, point.row).units, point.column)?.unit.selectable === true;
  return Object.freeze({
    handled:
      before.frame !== null &&
      (action === "cancel"
        ? before.dragging
        : action === "move" || action === "release"
          ? before.dragging
          : selectablePoint || (input.within !== undefined && after.dragging)) &&
      (input.button === undefined || input.button === "none" || input.button === "primary"),
    changed: after.revision !== before.revision,
    snapshot: after,
  });
}

/** Where the pointer is in the frame. A drag that leaves it stays at the edge, a press starts only on it. */
function pointerPoint(
  input: TextSelectionPointerInput,
  frame: TextSelectionRuntime["frame"],
): TextSelectionPoint | null {
  const point = textPoint(input);
  const outside =
    frame !== null &&
    (point.row < 0 || point.row >= frame.rows || point.column < 0 || point.column >= frame.columns);
  return input.action === "press" && outside ? null : checkedPoint(point, frame);
}

function textPoint(input: TextSelectionPointerInput): {
  readonly column: number;
  readonly row: number;
} {
  return { column: overColumn(input), row: input.row };
}

function pressSelection(
  state: TextSelectionRuntime,
  frame: NonNullable<TextSelectionRuntime["frame"]>,
  input: TextSelectionPointerInput,
  point: NonNullable<ReturnType<typeof checkedPoint>>,
): TextSelectionSnapshot {
  const at = input.arrivedAtMs ?? performance.now();
  const previous = at - state.lastClickAt <= MULTI_CLICK_MS ? state.lastClick : null;
  const clickCount = clickCountFor(input, point, previous, state.lastClickCount);
  const granularity = clickCount >= 3 ? "line" : clickCount >= 2 ? "word" : "cell";
  state.granularity = granularity;
  // Terminals keep Shift+click for their own selection, so Ctrl+click extends too.
  const extend = hasModifier(input.modifiers, "shift") || hasModifier(input.modifiers, "control");
  const clickedUnit = unitAt(selectionRow(frame, point.row).units, point.column);
  const anchor = extend && state.selection !== null ? state.selection.anchor : null;
  let start: TextSelectionPoint | null = point;
  state.dragGap = null;
  if (clickedUnit === undefined || !clickedUnit.unit.selectable) {
    const gap = { point, boxes: input.within ?? [] };
    if (!hasTextAround(frame, gap)) return createTextSelectionSnapshot(state);
    if (anchor === null) {
      start = granularity === "cell" ? null : clickedFromGap(frame, gap, granularity);
      if (start === null) state.dragGap = gap;
    }
  }
  if (start === null) {
    state.granularity = "cell";
    state.ends = undefined;
    state.selection = null;
  } else if (anchor === null) {
    state.ends = granularity === "line" ? [start, start] : undefined;
    state.selection = selectionAt(frame, start, granularity, state.wordPolicy);
  } else {
    state.ends = endsAt(state, point);
    state.selection = selectionBetween(frame, anchor, point, granularity, state.wordPolicy);
  }
  state.dragAnchor = state.selection?.anchor ?? point;
  state.dragRange = state.selection;
  state.dragging = true;
  state.dragPointer = point;
  state.dragArea = state.scroller?.at(point)?.node ?? null;
  state.scrolled = null;
  // The elements under a drag that scrolls later may be gone by then.
  state.progress = noProgress(
    state.dragArea === null ? undefined : readSources(frame, state.source, new Map()),
  );
  state.clicked = clickCount === 1 && anchor === null && start !== null;
  state.active = start !== null;
  state.focused = start !== null;
  state.lastClick = point;
  state.lastClickAt = at;
  state.lastClickCount = clickCount;
  return commitTextSelection(state);
}

/** Moves the free end of a drag to the pointer. */
function dragTo(
  state: TextSelectionRuntime,
  frame: TextSelectionFrame,
  point: TextSelectionPoint,
): void {
  if (state.dragGap !== null) {
    state.selection = selectionFromGap(frame, state.dragGap, point, state.wordPolicy);
    // Nothing is selected until the drag reaches text, and the keys stay with the app.
    state.active = state.selection !== null;
    state.focused = state.active;
    return;
  }
  state.ends = endsAt(state, point);
  state.selection = selectionBetween(
    frame,
    state.dragRange?.anchor ?? state.dragAnchor ?? point,
    point,
    state.granularity,
    state.wordPolicy,
  );
}

export function pointerTextSelection(
  state: TextSelectionRuntime,
  input: TextSelectionPointerInput,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  const action = input.action ?? "release";
  if (state.frame === null || !validPointer(input)) return createTextSelectionSnapshot(state);
  // A move that names no button during a drag: the release was never reported, as outside the window.
  if (action === "cancel" || (action === "move" && input.button === "none" && state.dragging)) {
    if (state.dragging) installScrolledFrame(state);
    endDrag(state);
    return commitTextSelection(state);
  }
  if (input.button !== undefined && input.button !== "none" && input.button !== "primary") {
    return createTextSelectionSnapshot(state);
  }
  const point = pointerPoint(input, state.frame);
  if (point === null) return createTextSelectionSnapshot(state);
  if (action === "press") return pressSelection(state, state.frame, input, point);
  if (action === "move") {
    if (!state.dragging || state.dragAnchor === null) return createTextSelectionSnapshot(state);
    // A terminal reports a move for every cell; one inside the pressed cell is not a drag.
    if (state.lastClick?.column === point.column && state.lastClick.row === point.row)
      return createTextSelectionSnapshot(state);
    state.lastClick = null;
    state.lastClickCount = 0;
    state.clicked = false;
    state.dragPointer = point;
    if (state.scrolled !== null) {
      installScrolledFrame(state);
      moveScrolled(state, point);
      return createTextSelectionSnapshot(state);
    }
    dragTo(state, state.frame, point);
    return commitTextSelection(state);
  }
  if (action === "release") {
    installScrolledFrame(state);
    if (!state.dragging) return createTextSelectionSnapshot(state);
    // A release where the press was leaves what the press selected.
    if (state.lastClick?.column !== point.column || state.lastClick.row !== point.row) {
      state.clicked = false;
      if (state.scrolled !== null) moveScrolled(state, point);
      else dragTo(state, state.frame, point);
    }
    endDrag(state);
    return commitTextSelection(state);
  }
  return createTextSelectionSnapshot(state);
}

export function dispatchTextSelectionKeyboard(
  state: TextSelectionRuntime,
  input: TextSelectionKeyboardInput,
): TextSelectionDispatch {
  const before = createTextSelectionSnapshot(state);
  if (state.disposed) return Object.freeze({ handled: false, changed: false, snapshot: before });
  const after = keyboardTextSelection(state, input);
  const key = input.key.toLowerCase();
  const handled =
    (key === "c" || key === "insert") &&
    input.eventType !== "release" &&
    engaged(state) &&
    state.selection !== null &&
    // A plain click marks nothing, so the copy key stays with the app (Ctrl+C interrupts).
    !state.clicked &&
    (hasModifier(input.modifiers, "control") || hasModifier(input.modifiers, "meta"));
  return Object.freeze({
    handled: handled || after.revision !== before.revision,
    changed: after.revision !== before.revision,
    snapshot: after,
  });
}

export function keyboardTextSelection(
  state: TextSelectionRuntime,
  input: TextSelectionKeyboardInput,
): TextSelectionSnapshot {
  if (state.disposed) return createTextSelectionSnapshot(state);
  if (input === null || typeof input !== "object" || typeof input.key !== "string") {
    throw new TypeError("text selection keyboard input must include a key");
  }
  if (input.eventType === "release") return createTextSelectionSnapshot(state);
  const key = input.key.toLowerCase();
  const modifiers = input.modifiers;
  if (
    (key === "c" || key === "insert") &&
    (hasModifier(modifiers, "control") || hasModifier(modifiers, "meta"))
  ) {
    return createTextSelectionSnapshot(state);
  }
  if (key === "escape")
    return engaged(state) ? clearTextSelection(state) : createTextSelectionSnapshot(state);
  if (state.frame === null || !engaged(state)) return createTextSelectionSnapshot(state);
  if (
    (key === "a" || key === "selectall") &&
    (hasModifier(modifiers, "control") || hasModifier(modifiers, "meta"))
  ) {
    return selectAllTextSelection(state);
  }
  return keyboardNavigate(state, key, modifiers);
}

function keyboardNavigate(
  state: TextSelectionRuntime,
  key: string,
  modifiers: readonly string[] | undefined,
): TextSelectionSnapshot {
  const frame = state.frame;
  if (frame === null) return createTextSelectionSnapshot(state);
  const point = state.selection?.extent ?? firstPoint(frame);
  if (point === null) return createTextSelectionSnapshot(state);
  const shift = hasModifier(modifiers, "shift");
  if (key === "home" || key === "end") {
    const target =
      key === "home" ? firstPointOnRow(frame, point.row) : lastPointOnRow(frame, point.row);
    if (target === null) return createTextSelectionSnapshot(state);
    return shift ? extendTextSelection(state, target) : selectTextSelection(state, target, "cell");
  }
  const direction =
    key === "arrowleft" || key === "arrowup"
      ? -1
      : key === "arrowright" || key === "arrowdown"
        ? 1
        : 0;
  if (direction === 0) return createTextSelectionSnapshot(state);
  const target = adjacentPoint(frame, point, key, direction);
  if (target === null) return createTextSelectionSnapshot(state);
  if (shift) return extendTextSelection(state, target);
  return selectTextSelection(state, target, "cell");
}

function selectAllTextSelection(state: TextSelectionRuntime): TextSelectionSnapshot {
  if (state.frame === null) return createTextSelectionSnapshot(state);
  const first = firstPoint(state.frame);
  const last = lastPoint(state.frame);
  if (first === null || last === null) return createTextSelectionSnapshot(state);
  state.granularity = "cell";
  state.ends = "all";
  state.selection = Object.freeze({ anchor: first, extent: last });
  state.clicked = false;
  state.active = true;
  return commitTextSelection(state);
}

function engaged(state: TextSelectionRuntime): boolean {
  return state.active || state.focused;
}

function clickCountFor(
  input: TextSelectionPointerInput,
  point: TextSelectionPoint,
  previous: TextSelectionPoint | null,
  previousCount: number,
): number {
  if (input.clickCount !== undefined) {
    if (!Number.isSafeInteger(input.clickCount) || input.clickCount < 1) {
      throw new RangeError("text selection click count must be positive");
    }
    return input.clickCount;
  }
  if (previous !== null && point.column === previous.column && point.row === previous.row) {
    return Math.min(3, previousCount + 1);
  }
  return 1;
}

function hasModifier(modifiers: readonly string[] | undefined, value: string): boolean {
  return (
    modifiers?.some(
      (modifier) => modifier === value || (value === "control" && modifier === "ctrl"),
    ) ?? false
  );
}
