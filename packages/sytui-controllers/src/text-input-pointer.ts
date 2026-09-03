import {
  failure,
  invalidInput,
  isFiniteInteger,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import { textInputDispatchResult } from "./text-input-dispatch.ts";
import {
  type TextInputNavigationCache,
  type TextLineRange,
  type TextInputWordPolicy,
  visualClusterWidth,
  wordRangeAt,
} from "./text-input-navigation.ts";
import type { TextInputMetricsCache } from "./text-input-metrics.ts";
import type { TextInputSnapshot } from "./text-input.ts";

/** Cell-relative pointer coordinates accepted by a text input controller. */
export interface TextInputPointerPosition {
  readonly column: number;
  readonly row: number;
}

export interface TextInputPointerContext {
  readonly snapshot: TextInputSnapshot;
  readonly disabled: boolean;
  readonly navigation: TextInputNavigationCache;
  readonly metrics: TextInputMetricsCache;
  /** Visual rows supplied by a wrapping textarea; logical rows otherwise. */
  readonly lines?: readonly TextLineRange[];
  readonly wordPolicy: TextInputWordPolicy;
  readonly anchor: number;
  readonly pointerAnchor: number | undefined;
  readonly pointerDragging: boolean;
  readonly setPointerAnchor: (anchor: number | undefined) => void;
  readonly setPointerDragging: (dragging: boolean) => void;
  readonly setAnchor: (anchor: number) => void;
  readonly setPreferredColumn: (column: number | undefined) => void;
  readonly commitState: (next: TextInputSnapshot) => ControllerResult<TextInputSnapshot>;
  readonly textState: (
    value: string,
    cursor: number,
    anchor: number,
    focused: boolean,
  ) => TextInputSnapshot;
}

type TextInputPointer = Extract<ControllerInput, { readonly kind: "pointer" }>;
type TextInputPointerPhase = NonNullable<TextInputPointer["phase"]>;

export function dispatchTextInputPointer(
  context: TextInputPointerContext,
  input: TextInputPointer,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  const validation = validatePointerInput(input);
  if (validation !== undefined) return failure(validation);
  const before = context.snapshot;
  const phase = pointerPhase(input.phase);
  if (phase === undefined) {
    return failure(invalidInput("input.pointer", String(input.phase), "a supported pointer phase"));
  }
  if (context.disabled) return textInputDispatchResult("input.pointer", before, before);
  if (phase === "wheel") {
    return failure(invalidInput("input.pointer", "wheel", "a caret or selection pointer phase"));
  }
  if (phase === "cancel") {
    context.setPointerDragging(false);
    context.setPointerAnchor(undefined);
    return textInputDispatchResult("input.pointer", before, before);
  }
  if (phase === "release" && !context.pointerDragging) {
    return textInputDispatchResult("input.pointer", before, before);
  }
  const offset = pointerOffset(context, input.column, input.row);
  if (offset === undefined) {
    return failure(
      invalidInput(
        "input.pointer",
        `${String(input.column)},${String(input.row)}`,
        "non-negative cell-relative pointer coordinates",
      ),
    );
  }
  if (phase === "press") return dispatchPointerPress(context, input, offset, before);
  if (phase === "move") return dispatchPointerMove(context, offset, before);
  return dispatchPointerRelease(context, offset, before);
}

function validatePointerInput(input: TextInputPointer) {
  if (pointerPhase(input.phase) === undefined) {
    return invalidInput("input.pointer", String(input.phase), "a supported pointer phase");
  }
  const modifiers = input.modifiers ?? [];
  if (
    !Array.isArray(modifiers) ||
    modifiers.some(
      (modifier) =>
        modifier !== "alt" && modifier !== "control" && modifier !== "meta" && modifier !== "shift",
    )
  ) {
    return invalidInput("input.pointer", "invalid modifiers", "known key modifiers");
  }
  if (
    input.clickCount !== undefined &&
    (!isFiniteInteger(input.clickCount) || input.clickCount < 1)
  ) {
    return invalidInput("input.pointer", String(input.clickCount), "a positive click count");
  }
  return undefined;
}

function pointerPhase(value: TextInputPointer["phase"]): TextInputPointerPhase | undefined {
  if (
    value === "cancel" ||
    value === "move" ||
    value === "press" ||
    value === "release" ||
    value === "wheel"
  ) {
    return value;
  }
  return undefined;
}

function dispatchPointerPress(
  context: TextInputPointerContext,
  input: TextInputPointer,
  offset: number,
  before: TextInputSnapshot,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  if (input.gesture !== "activate" && input.gesture !== "drag") {
    return failure(invalidInput("input.pointer", input.gesture, "activate or drag"));
  }
  const modifiers = input.modifiers ?? [];
  const doubleClick = (input.clickCount ?? 1) >= 2;
  const word = doubleClick
    ? wordRangeAt(
        context.snapshot.value,
        offset,
        context.navigation.words(context.snapshot.value),
        context.wordPolicy,
      )
    : undefined;
  const anchor =
    word === undefined ? (modifiers.includes("shift") ? context.anchor : offset) : word.start;
  const cursor = word?.end ?? offset;
  context.setPointerAnchor(anchor);
  context.setPointerDragging(true);
  context.setAnchor(anchor);
  context.setPreferredColumn(undefined);
  const next = context.commitState(context.textState(context.snapshot.value, cursor, anchor, true));
  if (!next.ok) return next;
  return textInputDispatchResult("input.pointer", before, next.value);
}

function dispatchPointerMove(
  context: TextInputPointerContext,
  offset: number,
  before: TextInputSnapshot,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  if (!context.pointerDragging) return textInputDispatchResult("input.pointer", before, before);
  const anchor = context.pointerAnchor ?? context.anchor;
  context.setAnchor(anchor);
  context.setPreferredColumn(undefined);
  const next = context.commitState(
    context.textState(context.snapshot.value, offset, anchor, context.snapshot.focused),
  );
  if (!next.ok) return next;
  return textInputDispatchResult("input.pointer", before, next.value);
}

function dispatchPointerRelease(
  context: TextInputPointerContext,
  offset: number,
  before: TextInputSnapshot,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  const anchor = context.pointerAnchor ?? context.anchor;
  context.setPointerDragging(false);
  context.setPointerAnchor(undefined);
  context.setAnchor(anchor);
  context.setPreferredColumn(undefined);
  const next = context.commitState(
    context.textState(context.snapshot.value, offset, anchor, context.snapshot.focused),
  );
  if (!next.ok) return next;
  return textInputDispatchResult("input.pointer", before, next.value);
}

function pointerOffset(
  context: TextInputPointerContext,
  column: number | undefined,
  row: number | undefined,
): number | undefined {
  if (column === undefined || row === undefined) return undefined;
  const value = context.snapshot.value;
  const metrics = context.metrics.get(value);
  return textInputOffsetAt(
    { column, row },
    context.snapshot.viewport,
    context.lines ?? context.navigation.lines(value),
    metrics.boundaries,
    metrics.widths,
    value,
    context.snapshot.viewport.width,
  );
}

/**
 * Resolve a cell-relative pointer position to a UTF-16 grapheme boundary.
 * Coordinates are relative to the input viewport; callers own hit-region
 * validation, while this helper keeps wide clusters and scrolled lines safe.
 */
export function textInputOffsetAt(
  position: TextInputPointerPosition,
  viewport: Readonly<{
    readonly topLine: number;
    readonly leftColumn: number;
  }>,
  lines: readonly TextLineRange[],
  boundaries: readonly number[],
  widths: readonly number[],
  value = "",
  columns = Number.MAX_SAFE_INTEGER,
): number | undefined {
  if (
    !Number.isSafeInteger(position.column) ||
    !Number.isSafeInteger(position.row) ||
    !Number.isSafeInteger(viewport.topLine) ||
    !Number.isSafeInteger(viewport.leftColumn) ||
    position.column < 0 ||
    position.row < 0 ||
    viewport.topLine < 0 ||
    viewport.leftColumn < 0
  ) {
    return undefined;
  }
  const lineIndex = Math.min(lines.length - 1, viewport.topLine + position.row);
  const line = lines[Math.max(0, lineIndex)];
  if (line === undefined) return boundaries[boundaries.length - 1];
  const first = lowerBound(boundaries, line.start);
  const last = lowerBound(boundaries, line.end);
  if (first > last || last >= boundaries.length) return undefined;
  const visibleStart = Math.min(last, first + viewport.leftColumn);
  if (position.column === 0 || visibleStart === last) return boundaries[visibleStart];

  let cell = 0;
  for (let index = visibleStart; index < last; index += 1) {
    const width = visualClusterWidth(value, boundaries, widths, index, cell, columns);
    const midpoint = cell + Math.max(1, Math.ceil(width / 2));
    if (position.column < midpoint) return boundaries[index];
    cell += width;
    if (position.column < cell) return boundaries[index + 1];
  }
  return boundaries[last] ?? line.end;
}

function lowerBound(values: readonly number[], target: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const value = values[middle];
    if (value === undefined || value >= target) end = middle;
    else start = middle + 1;
  }
  return start;
}
