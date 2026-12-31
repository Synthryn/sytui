import {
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
  lineIndexAt,
  visualClusterWidth,
  wordRangeAt,
} from "./text-input-navigation.ts";
import type { TextInputMetricsCache } from "./text-input-metrics.ts";
import type { TextInputSnapshot } from "./text-input.ts";
import { failure } from "../runtime/result.ts";
import { lowerBound } from "./text-input-graphemes.ts";

/** What a press selected: a drag from it grows by the same unit and never shrinks below it. */
export interface TextInputPointerOrigin {
  readonly start: number;
  readonly end: number;
  readonly unit: "character" | "word" | "line";
}

interface PointerHit {
  readonly offset: number;
  readonly affinity: "leading" | "trailing";
}

interface TextInputPointerPosition {
  readonly column: number;
  readonly row: number;
}

export interface TextInputPointerContext {
  readonly snapshot: TextInputSnapshot;
  readonly navigation: TextInputNavigationCache;
  readonly metrics: TextInputMetricsCache;
  readonly lines: readonly TextLineRange[];
  readonly wordPolicy: TextInputWordPolicy;
  readonly anchor: number;
  readonly pointerOrigin: TextInputPointerOrigin | undefined;
  readonly pointerDragging: boolean;
  readonly setPointerOrigin: (origin: TextInputPointerOrigin | undefined) => void;
  readonly setPointerDragging: (dragging: boolean) => void;
  readonly setAnchor: (anchor: number) => void;
  readonly setPreferredColumn: (column: number | undefined) => void;
  readonly setRowStart: (offset: number) => void;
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
  const phase = pointerPhase(input.phase);
  if (phase === undefined) {
    return failure(invalidInput("input.pointer", String(input.phase), "a supported pointer phase"));
  }
  const validation = validatePointerInput(input);
  if (validation !== undefined) return failure(validation);
  const before = context.snapshot;
  if (before.disabled) return textInputDispatchResult("input.pointer", before, before);
  if (phase === "wheel") {
    return failure(invalidInput("input.pointer", "wheel", "a caret or selection pointer phase"));
  }
  if (phase === "cancel") {
    context.setPointerDragging(false);
    context.setPointerOrigin(undefined);
    return textInputDispatchResult("input.pointer", before, before);
  }
  if (phase === "release" && !context.pointerDragging) {
    return textInputDispatchResult("input.pointer", before, before);
  }
  const hit = pointerHit(context, input);
  if (hit === undefined) {
    return failure(
      invalidInput(
        "input.pointer",
        `${String(input.column)},${String(input.row)}`,
        "cell-relative pointer coordinates",
      ),
    );
  }
  if (phase === "press") return dispatchPointerPress(context, input, hit, before);
  if (phase === "move" && !context.pointerDragging) {
    return textInputDispatchResult("input.pointer", before, before);
  }
  const extended = extendTo(context, hit, before);
  if (phase === "release") {
    context.setPointerDragging(false);
    context.setPointerOrigin(undefined);
  }
  return extended;
}

function validatePointerInput(input: TextInputPointer) {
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
  hit: PointerHit,
  before: TextInputSnapshot,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  if (input.gesture !== "activate" && input.gesture !== "drag") {
    return failure(invalidInput("input.pointer", input.gesture, "activate or drag"));
  }
  // Terminals keep Shift+click for their own selection, so Ctrl+click extends too.
  const extending = (input.modifiers ?? []).some(
    (modifier) => modifier === "shift" || modifier === "control",
  );
  const clicks = extending ? 1 : (input.clickCount ?? 1);
  const unit = clicks >= 3 ? "line" : clicks === 2 ? "word" : "character";
  const origin: TextInputPointerOrigin = extending
    ? { start: context.anchor, end: context.anchor, unit }
    : { ...unitRangeAt(context, hit, unit), unit };
  context.setPointerOrigin(origin);
  context.setPointerDragging(true);
  return selectFrom(context, origin, extending ? hit.offset : origin.end, before, true, hit);
}

/** Selects from the press to the unit under the pointer, keeping the whole unit first pressed. */
function extendTo(
  context: TextInputPointerContext,
  hit: PointerHit,
  before: TextInputSnapshot,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  const origin = context.pointerOrigin ?? {
    start: context.anchor,
    end: context.anchor,
    unit: "character",
  };
  const reached = unitRangeAt(context, hit, origin.unit);
  const cursor = reached.start < origin.start ? reached.start : Math.max(origin.end, reached.end);
  return selectFrom(context, origin, cursor, before, context.snapshot.focused, hit);
}

function selectFrom(
  context: TextInputPointerContext,
  origin: TextInputPointerOrigin,
  cursor: number,
  before: TextInputSnapshot,
  focused: boolean,
  hit: PointerHit,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  const anchor = cursor < origin.start ? origin.end : origin.start;
  context.setAnchor(anchor);
  context.setPreferredColumn(undefined);
  const next = context.commitState(
    context.textState(context.snapshot.value, cursor, anchor, focused),
  );
  if (!next.ok) return next;
  // A caret put before the character under the pointer is drawn on that character's row.
  if (hit.affinity === "leading" && cursor === hit.offset) context.setRowStart(cursor);
  return textInputDispatchResult("input.pointer", before, next.value);
}

function unitRangeAt(
  context: TextInputPointerContext,
  { offset, affinity }: PointerHit,
  unit: TextInputPointerOrigin["unit"],
): Readonly<{ readonly start: number; readonly end: number }> {
  const point = { start: offset, end: offset };
  if (unit === "character") return point;
  const value = context.metrics.layoutText(context.snapshot.value);
  // The unit is that of the character under the pointer, which ends at a trailing offset.
  const probe = affinity === "trailing" ? Math.max(0, offset - 1) : offset;
  if (unit === "word") {
    return wordRangeAt(value, probe, context.navigation.words(value), context.wordPolicy) ?? point;
  }
  const lines = context.navigation.lines(value);
  return lines[lineIndexAt(lines, probe)] ?? point;
}

function pointerHit(
  context: TextInputPointerContext,
  input: TextInputPointer,
): PointerHit | undefined {
  if (input.offset !== undefined) {
    if (!isFiniteInteger(input.offset) || input.offset < 0) return undefined;
    return { offset: input.offset, affinity: input.affinity ?? "leading" };
  }
  // Only a running drag may leave the viewport: it scrolls the text under the pointer.
  const outside = (input.column ?? 0) < 0 || (input.row ?? 0) < 0;
  if (outside && (input.phase === "press" || !context.pointerDragging)) return undefined;
  const offset = pointerOffset(context, input.column, input.row);
  return offset === undefined ? undefined : { offset, affinity: "leading" };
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
    context.lines,
    metrics.boundaries,
    metrics.widths,
    context.metrics.layoutText(value),
    context.snapshot.viewport.width,
  );
}

// Coordinates are viewport-relative and may lie outside it while a drag scrolls the text.
function textInputOffsetAt(
  position: TextInputPointerPosition,
  viewport: Readonly<{
    readonly topLine: number;
    readonly leftColumn: number;
  }>,
  lines: readonly TextLineRange[],
  boundaries: readonly number[],
  widths: readonly number[],
  value: string,
  columns: number,
): number | undefined {
  if (
    !Number.isSafeInteger(position.column) ||
    !Number.isSafeInteger(position.row) ||
    !Number.isSafeInteger(viewport.topLine) ||
    !Number.isSafeInteger(viewport.leftColumn) ||
    viewport.topLine < 0 ||
    viewport.leftColumn < 0
  ) {
    return undefined;
  }
  const lineIndex = Math.max(0, Math.min(lines.length - 1, viewport.topLine + position.row));
  const line = lines[lineIndex];
  if (line === undefined) return boundaries[boundaries.length - 1];
  const first = lowerBound(boundaries, line.start);
  const last = lowerBound(boundaries, line.end);
  if (first > last || last >= boundaries.length) return undefined;
  const visibleStart = Math.min(
    last,
    Math.max(first, first + viewport.leftColumn + Math.min(0, position.column)),
  );
  if (position.column <= 0 || visibleStart === last) return boundaries[visibleStart];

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
