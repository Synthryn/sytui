import { graphemeMetrics } from "./text-input-graphemes.ts";
import { wordRangeAt, type TextInputWordPolicy } from "./text-input-navigation.ts";
import type { TextSelectionFrame } from "./text-selection-frame.ts";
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
      const range = wordRangeAt(row.text, unit.start, undefined, policy);
      if (range !== undefined) {
        const selected = row.units.filter(
          (candidate) => candidate.start < range.end && range.start < candidate.end,
        );
        if (selected.length > 0) return rangeForUnits(selected, point);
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
  const targetUnit = unitAt(selectionRow(frame, point.row).units, point.column);
  if (targetUnit === undefined || !targetUnit.unit.selectable) return base;
  const target = selectionAt(frame, point, granularity, policy);
  if (comparePoint(target.extent, base.anchor) < 0) {
    return Object.freeze({ anchor: base.extent, extent: target.anchor });
  }
  if (comparePoint(target.anchor, base.extent) > 0) {
    return Object.freeze({ anchor: base.anchor, extent: target.extent });
  }
  return base;
}

function rangeForUnits(
  units: readonly SelectionRowUnit[],
  fallback: TextSelectionPoint,
): TextSelectionRange {
  const first = units[0]?.unit;
  const last = units.at(-1)?.unit;
  if (first === undefined || last === undefined)
    return Object.freeze({ anchor: fallback, extent: fallback });
  return Object.freeze({
    anchor: Object.freeze({ column: first.column, row: first.row }),
    extent: Object.freeze({ column: last.column + last.width - 1, row: last.row }),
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

export function extractSelection(frame: TextSelectionFrame, selection: TextSelectionRange): string {
  const start = orderedPoint(selection.anchor, selection.extent);
  const end =
    comparePoint(selection.anchor, selection.extent) <= 0 ? selection.extent : selection.anchor;
  const lines: string[] = [];
  for (let row = start.row; row <= end.row; row += 1) {
    const left = row === start.row ? start.column : 0;
    const right = row === end.row ? end.column : frame.columns - 1;
    const line: string[] = [];
    let cursor = left;
    for (const entry of selectionRow(frame, row).units) {
      const unit = entry.unit;
      if (!unit.selectable || unit.column + unit.width <= left || unit.column > right) continue;
      if (unit.column > cursor) line.push(" ".repeat(unit.column - cursor));
      line.push(unit.text);
      cursor = Math.max(cursor, unit.column + unit.width);
    }
    lines.push(line.join("").trimEnd());
  }
  return lines.join("\n");
}

function orderedPoint(left: TextSelectionPoint, right: TextSelectionPoint): TextSelectionPoint {
  return comparePoint(left, right) <= 0 ? left : right;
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
