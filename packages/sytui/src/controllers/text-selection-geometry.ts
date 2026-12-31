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
    const row = readRow(selectionRow(frame, point.row));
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
        if (selected.length > 0) return rangeForUnits(selected, range, readsLeftward(row, unit));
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
  leftward: boolean,
): TextSelectionRange {
  const first = units[0];
  const last = units.at(-1);
  const row = first?.unit.row ?? 0;
  const left = Math.min(...units.map(({ unit }) => unit.column));
  const right = Math.max(...units.map(({ unit }) => unit.column + unit.width - 1));
  const start =
    first !== undefined && range.start > first.start
      ? { textStart: range.start - first.start }
      : {};
  const end = last !== undefined && range.end < last.end ? { textEnd: range.end - last.start } : {};
  return Object.freeze({
    anchor: Object.freeze({ column: left, row, ...(leftward ? end : start) }),
    extent: Object.freeze({ column: right, row, ...(leftward ? start : end) }),
  });
}

/** Whether the text at `unit` is read from right to left: its neighbour in the text says. */
function readsLeftward(row: SelectionRow, unit: SelectionRowUnit): boolean {
  const at = row.units.indexOf(unit);
  const next = row.units[at + 1];
  const previous = row.units[at - 1];
  if (next !== undefined && next.unit.span.sourceNode === unit.unit.span.sourceNode)
    return next.unit.column < unit.unit.column;
  return previous !== undefined && previous.unit.column > unit.unit.column;
}

const startOf = ({ unit }: SelectionRowUnit): number => unit.span.sourceStart ?? 0;

/** `row` with the graphemes of each text in the order they are read in, where that is another. */
function readRow(row: SelectionRow): SelectionRow {
  const texts = Map.groupBy(
    row.units.keys(),
    (place) => row.units[place]?.unit.span.sourceNode ?? null,
  );
  const units = [...row.units];
  let moved = false;
  for (const [node, places] of texts) {
    if (node === null) continue;
    const members = places.flatMap((place) => row.units[place] ?? []);
    const read = members.toSorted((left, right) => startOf(left) - startOf(right));
    for (const [index, place] of places.entries()) {
      const unit = read[index];
      if (unit === undefined || unit === units[place]) continue;
      units[place] = unit;
      moved = true;
    }
  }
  if (!moved) return row;
  let text = "";
  let previous: SelectionUnit | undefined;
  const placed = units.map(({ unit }) => {
    if (previous !== undefined && columnsBetween(previous, unit) > 0) text += " ";
    const start = text.length;
    text += unit.text;
    previous = unit;
    return Object.freeze({ unit, start, end: text.length });
  });
  return Object.freeze({ text, units: Object.freeze(placed) });
}

/** The columns between two graphemes of a row, whichever is the left one. */
function columnsBetween(one: SelectionUnit, other: SelectionUnit): number {
  return Math.max(
    0,
    one.column - other.column - other.width,
    other.column - one.column - one.width,
  );
}

function wholeSpan(length: number): Readonly<{
  boundaries: readonly number[];
  widths: readonly number[];
}> {
  return { boundaries: [0, length], widths: [1] };
}

const ROWS = new WeakMap<
  TextSelectionFrame,
  ReadonlyMap<number, readonly TextSelectionFrame["spans"][number][]>
>();

/** The spans of each row: a frame is read row by row, and a long selection has thousands. */
function spansByRow(frame: TextSelectionFrame) {
  const known = ROWS.get(frame);
  if (known !== undefined) return known;
  const rows = Map.groupBy(frame.spans, (span) => span.row);
  ROWS.set(frame, rows);
  return rows;
}

export function selectionRow(frame: TextSelectionFrame, row: number): SelectionRow {
  const units: SelectionRowUnit[] = [];
  const spans = spansByRow(frame).get(row) ?? [];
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
    const taken = selectionRow(frame, row)
      .units.map(({ unit }) => unit)
      .filter(
        (unit) =>
          unit.selectable &&
          unit.column + unit.width > left &&
          unit.column <= right &&
          !reader.isMasked(unit.span),
      );
    for (const unit of reader.inReadingOrder(taken)) {
      const tab = reader.isTab(unit.span);
      if (tab && previous?.span === unit.span) continue;
      if (previous !== undefined && previous.span !== unit.span)
        text += reader.between(previous.span, unit.span) ?? layoutGap(previous, unit, taken);
      text += tab ? "\t" : reader.written(unit.span, textWithin(unit, start, end));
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
  const held = [start, end].filter(
    (point) =>
      point.row === unit.row &&
      point.column >= unit.column &&
      point.column < unit.column + unit.width,
  );
  return unit.text.slice(
    held.find((point) => point.textStart !== undefined)?.textStart,
    held.find((point) => point.textEnd !== undefined)?.textEnd,
  );
}

const noSource: TextSelectionSourceLookup = () => undefined;

/**
 * Between two texts with nothing in common but the screen: line breaks for rows, blanks for the
 * columns none of the `taken` graphemes of the row is on.
 */
function layoutGap(
  before: SelectionUnit,
  after: SelectionUnit,
  taken: readonly SelectionUnit[],
): string {
  if (before.row !== after.row) return "\n".repeat(after.row - before.row);
  const from = Math.min(before.column + before.width, after.column + after.width);
  const to = Math.max(before.column, after.column);
  let blanks = columnsBetween(before, after);
  for (const { column, width } of taken) if (column >= from && column < to) blanks -= width;
  return " ".repeat(Math.max(0, blanks));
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
