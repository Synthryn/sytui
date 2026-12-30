import { graphemeMetrics } from "./text-input-graphemes.ts";
import { wordRangeAt, type TextInputWordPolicy } from "./text-input-navigation.ts";
import type { TextSelectionFrame } from "./text-selection-frame.ts";
import { SelectionSourceReader, type TextSelectionSourceLookup } from "./text-selection-source.ts";
import type {
  TextSelectionGranularity,
  TextSelectionPoint,
  TextSelectionRange,
} from "./text-selection-snapshot.ts";

interface SelectionUnit {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  readonly selectable: boolean;
  readonly span: TextSelectionFrame["spans"][number];
}

export interface SelectionRowUnit {
  readonly unit: SelectionUnit;
  readonly start: number;
  readonly end: number;
}

export interface SelectionRow {
  readonly text: string;
  readonly units: readonly SelectionRowUnit[];
}

export function selectionAt(
  frame: TextSelectionFrame,
  point: TextSelectionPoint,
  granularity: TextSelectionGranularity,
  policy: TextInputWordPolicy,
): TextSelectionRange {
  if (granularity === "line") {
    return Object.freeze({
      anchor: Object.freeze({ column: 0, row: point.row }),
      extent: Object.freeze({ column: frame.columns - 1, row: point.row }),
    });
  }
  if (granularity === "word") {
    const row = selectionRow(frame, point.row);
    const unit = unitAt(row.units, point.column);
    if (unit !== undefined) {
      const range = wordRangeAt(
        row.text,
        unit.start + wordOffset(unit.unit.text, point),
        undefined,
        policy,
      );
      if (range !== undefined) {
        const selected = row.units.filter(
          (candidate) => candidate.start < range.end && range.start < candidate.end,
        );
        if (selected.length > 0) return rangeForUnits(selected, range, point);
      }
    }
  }
  const unit = unitAt(selectionRow(frame, point.row).units, point.column);
  if (unit === undefined) return Object.freeze({ anchor: point, extent: point });
  return Object.freeze({
    anchor: Object.freeze({ column: unit.unit.column, row: unit.unit.row }),
    extent: Object.freeze({ column: unit.unit.column + unit.unit.width - 1, row: unit.unit.row }),
  });
}

export function selectionBetween(
  frame: TextSelectionFrame,
  anchor: TextSelectionPoint,
  point: TextSelectionPoint,
  granularity: TextSelectionGranularity,
  policy: TextInputWordPolicy,
): TextSelectionRange {
  const base = selectionAt(frame, anchor, granularity, policy);
  const reached = nearestSelectable(frame, point);
  if (reached === null) return base;
  const target = selectionAt(frame, reached, granularity, policy);
  // Two words can share a cell, so a word is past another when it reaches further, not when
  // it starts after the other ends.
  if (comparePoint(target.anchor, base.anchor) < 0) {
    return Object.freeze({ anchor: base.extent, extent: target.anchor });
  }
  if (comparePoint(target.extent, base.extent) > 0) {
    return Object.freeze({ anchor: base.anchor, extent: target.extent });
  }
  return base;
}

/**
 * Where to look for the word in a cell several graphemes share: where the end of a selection
 * stands inside it, else at its first letter.
 */
function wordOffset(text: string, { textStart, textEnd }: TextSelectionPoint): number {
  if (textStart !== undefined) return textStart;
  if (textEnd !== undefined) return textEnd - 1;
  return Math.max(0, text.search(/[\p{L}\p{N}]/u));
}

function rangeForUnits(
  units: readonly SelectionRowUnit[],
  range: Readonly<{ start: number; end: number }>,
  fallback: TextSelectionPoint,
): TextSelectionRange {
  const first = units[0];
  const last = units.at(-1);
  if (first === undefined || last === undefined)
    return Object.freeze({ anchor: fallback, extent: fallback });
  return Object.freeze({
    anchor: Object.freeze({
      column: first.unit.column,
      row: first.unit.row,
      ...(range.start > first.start ? { textStart: range.start - first.start } : {}),
    }),
    extent: Object.freeze({
      column: last.unit.column + last.unit.width - 1,
      row: last.unit.row,
      ...(range.end < last.end ? { textEnd: range.end - last.start } : {}),
    }),
  });
}

function wholeSpan(length: number): Readonly<{
  boundaries: readonly number[];
  widths: readonly number[];
}> {
  return { boundaries: [0, length], widths: [1] };
}

export function selectionRow(frame: TextSelectionFrame, row: number): SelectionRow {
  const units: SelectionRowUnit[] = [];
  const spans = frame.spans.filter((span) => span.row === row);
  let column = 0;
  let text = "";
  for (const span of spans) {
    if (span.column > column) {
      const gap = " ".repeat(span.column - column);
      text += gap;
      column = span.column;
    }
    const measured = graphemeMetrics(span.text, frame.unicodeProfile);
    // The engine laid the span out; where this runtime's grapheme rules add up to another
    // width, the span is selected whole rather than split at columns nobody painted.
    const agrees = measured.widths.reduce((total, width) => total + width, 0) === span.width;
    const metrics = agrees ? measured : wholeSpan(span.text.length);
    let localColumn = span.column;
    for (let index = 0; index < metrics.widths.length; index += 1) {
      const start = metrics.boundaries[index];
      const end = metrics.boundaries[index + 1];
      if (start === undefined || end === undefined) continue;
      const width =
        metrics.widths.length === 1 ? span.width : Math.max(1, metrics.widths[index] ?? 1);
      const value = span.text.slice(start, end);
      const unit = Object.freeze({
        row,
        column: localColumn,
        width,
        text: value,
        selectable: span.selectable !== false,
        span,
      });
      const unitStart = text.length;
      text += value;
      units.push(Object.freeze({ unit, start: unitStart, end: text.length }));
      localColumn += width;
    }
    column = Math.max(column, span.column + span.width);
  }
  return Object.freeze({ text, units: Object.freeze(units) });
}

export function unitAt(
  units: readonly SelectionRowUnit[],
  column: number,
): SelectionRowUnit | undefined {
  return units.find(({ unit }) => column >= unit.column && column < unit.column + unit.width);
}

/**
 * The selection held to the columns of one box, when it begins and ends in that box: the two
 * sides of a split diff are two boxes, and a drag down one must not take the other.
 */
export function withinBox(
  frame: TextSelectionFrame,
  selection: TextSelectionRange,
  lookup: TextSelectionSourceLookup | undefined,
): TextSelectionRange {
  if (lookup === undefined) return selection;
  const boxAt = (point: TextSelectionPoint): string | null => {
    const node = unitAt(selectionRow(frame, point.row).units, point.column)?.unit.span.sourceNode;
    return typeof node === "string" ? (lookup(node)?.box ?? null) : null;
  };
  const box = boxAt(selection.anchor);
  if (box === null || boxAt(selection.extent) !== box) return selection;
  let left = frame.columns;
  let right = 0;
  for (const span of frame.spans) {
    if (typeof span.sourceNode !== "string" || lookup(span.sourceNode)?.box !== box) continue;
    left = Math.min(left, span.column);
    right = Math.max(right, span.column + span.width - 1);
  }
  return Object.freeze({ anchor: selection.anchor, extent: selection.extent, left, right });
}

/**
 * The text a selection copies. Rows and columns decide which graphemes are in it; what stands
 * between them comes from the source, so padding, gutters and soft wraps add nothing.
 */
export function extractSelection(
  frame: TextSelectionFrame,
  selection: TextSelectionRange,
  lookup?: TextSelectionSourceLookup,
): string {
  const [start, end] =
    comparePoint(selection.anchor, selection.extent) <= 0
      ? [selection.anchor, selection.extent]
      : [selection.extent, selection.anchor];
  const reader = new SelectionSourceReader(
    frame.spans,
    (row) => row >= start.row && row <= end.row,
    lookup ?? noSource,
  );
  let text = "";
  let previous: SelectionUnit | undefined;
  for (let row = start.row; row <= end.row; row += 1) {
    const left = Math.max(row === start.row ? start.column : 0, selection.left ?? 0);
    const last = row === end.row ? end.column : frame.columns - 1;
    const right = Math.min(last, selection.right ?? last);
    for (const { unit } of selectionRow(frame, row).units) {
      if (!unit.selectable || unit.column + unit.width <= left || unit.column > right) continue;
      const tab = reader.isTab(unit.span);
      if (tab && previous?.span === unit.span) continue;
      if (previous !== undefined && previous.span !== unit.span)
        text += reader.between(previous.span, unit.span) ?? layoutGap(previous, unit);
      text += tab ? "\t" : textWithin(unit, start, end);
      previous = unit;
    }
  }
  // An empty line of a code block is one drawn blank; no copied line ends in blanks.
  return text.replaceAll(/[ \t]+$/gmu, "");
}

/** The part of a unit the selection takes: all of it, but for a word that starts or ends inside. */
function textWithin(
  unit: SelectionUnit,
  start: TextSelectionPoint,
  end: TextSelectionPoint,
): string {
  const holds = (point: TextSelectionPoint): boolean =>
    point.row === unit.row &&
    point.column >= unit.column &&
    point.column < unit.column + unit.width;
  return unit.text.slice(
    holds(start) ? start.textStart : undefined,
    holds(end) ? end.textEnd : undefined,
  );
}

const noSource: TextSelectionSourceLookup = () => undefined;

/** Between two texts with nothing in common but the screen: line breaks for rows, blanks for columns. */
function layoutGap(left: SelectionUnit, right: SelectionUnit): string {
  if (left.row !== right.row) return "\n".repeat(right.row - left.row);
  return " ".repeat(Math.max(0, right.column - left.column - left.width));
}

/**
 * Where a drag is when the pointer is on no selectable text: the last one at or before it in its
 * row, else the end of the nearest row above, else the start of the nearest row below.
 */
export function nearestSelectable(
  frame: TextSelectionFrame,
  point: TextSelectionPoint,
): TextSelectionPoint | null {
  const units = selectionRow(frame, point.row).units.filter(({ unit }) => unit.selectable);
  const unit = units.findLast((entry) => entry.unit.column <= point.column) ?? units[0];
  if (unit !== undefined) return Object.freeze({ column: unit.unit.column, row: point.row });
  for (let row = point.row - 1; row >= 0; row -= 1) {
    const last = lastPointOnRow(frame, row);
    if (last !== null) return last;
  }
  for (let row = point.row + 1; row < frame.rows; row += 1) {
    const first = firstPointOnRow(frame, row);
    if (first !== null) return first;
  }
  return null;
}

function comparePoint(left: TextSelectionPoint, right: TextSelectionPoint): number {
  return left.row - right.row || left.column - right.column;
}

export function firstPoint(frame: TextSelectionFrame): TextSelectionPoint | null {
  const unit = frame.spans.find((span) => span.selectable !== false);
  return unit === undefined ? null : Object.freeze({ column: unit.column, row: unit.row });
}

export function lastPoint(frame: TextSelectionFrame): TextSelectionPoint | null {
  const spans = frame.spans.filter((span) => span.selectable !== false);
  const span = spans.at(-1);
  return span === undefined
    ? null
    : Object.freeze({ column: span.column + span.width - 1, row: span.row });
}

export function firstPointOnRow(frame: TextSelectionFrame, row: number): TextSelectionPoint | null {
  const unit = selectionRow(frame, row).units.find(({ unit: candidate }) => candidate.selectable);
  return unit === undefined
    ? null
    : Object.freeze({ column: unit.unit.column, row: unit.unit.row });
}

export function lastPointOnRow(frame: TextSelectionFrame, row: number): TextSelectionPoint | null {
  const units = selectionRow(frame, row).units.filter(
    ({ unit: candidate }) => candidate.selectable,
  );
  const unit = units.at(-1)?.unit;
  return unit === undefined
    ? null
    : Object.freeze({ column: unit.column + unit.width - 1, row: unit.row });
}

export function adjacentPoint(
  frame: TextSelectionFrame,
  point: TextSelectionPoint,
  key: string,
  direction: -1 | 1,
): TextSelectionPoint | null {
  if (key === "arrowup" || key === "arrowdown") {
    const row = point.row + direction;
    if (row < 0 || row >= frame.rows) return null;
    const units = selectionRow(frame, row).units.filter(({ unit }) => unit.selectable);
    const candidate = units.reduce<SelectionUnit | null>((closest, entry) => {
      const current = entry.unit;
      if (closest === null) return current;
      const currentDistance = Math.abs(current.column - point.column);
      const closestDistance = Math.abs(closest.column - point.column);
      return currentDistance < closestDistance ? current : closest;
    }, null);
    return candidate === null
      ? null
      : Object.freeze({ column: candidate.column, row: candidate.row });
  }
  const units = selectionRow(frame, point.row).units.filter(({ unit }) => unit.selectable);
  const currentIndex = units.findIndex(
    ({ unit }) => point.column >= unit.column && point.column < unit.column + unit.width,
  );
  const index =
    currentIndex < 0 ? (direction < 0 ? units.length - 1 : 0) : currentIndex + direction;
  const candidate = units[index]?.unit;
  return candidate === undefined
    ? null
    : Object.freeze({ column: candidate.column, row: candidate.row });
}
