import type { TextSelectionFrame } from "./text-selection-frame.ts";
import {
  columnsBetween,
  comparePoint,
  selectionRow,
  unitAt,
  type SelectionUnit,
} from "./text-selection-geometry.ts";
import {
  ancestryOf,
  documentOrder,
  layersOf,
  type SelectionLayers,
} from "./text-selection-layers.ts";
import type { TextSelectionPoint, TextSelectionRange } from "./text-selection-snapshot.ts";
import {
  SelectionSourceReader,
  type TextSelectionSourceLookup,
  type TextSelectionStep,
} from "./text-selection-source.ts";

/**
 * The cells a selection was made between, where its range does not say: one of whole lines goes
 * from edge to edge. `all` is a selection of everything.
 */
export type SelectionEnds = readonly TextSelectionPoint[] | "all";

/** The graphemes taken from one row of one layer. */
interface TakenRow {
  readonly units: readonly SelectionUnit[];
  /** Whether the row follows on the one before it on screen, so that the rows between count. */
  readonly follows: boolean;
}

const noSource: TextSelectionSourceLookup = () => undefined;

/**
 * The text a selection copies. Rows and columns decide which graphemes are in it, covered or not;
 * what stands between them comes from the source, so padding, gutters and soft wraps add nothing.
 * A box over the selected text is copied where the document has it, when a browser would: with an
 * end of the selection in it, or between two texts that are selected.
 */
export function extractSelection(
  frame: TextSelectionFrame,
  selection: TextSelectionRange,
  lookup: TextSelectionSourceLookup = noSource,
  ends: SelectionEnds = [selection.anchor, selection.extent],
): string {
  if ((frame.covered ?? []).length === 0)
    return extractLayers({ page: frame, over: [] }, selection, lookup, ends);
  const within =
    ends === "all"
      ? []
      : ends.map((point) => {
          const unit = unitAt(selectionRow(frame, point.row).units, point.column)?.unit;
          const node = unit?.selectable === true ? unit.span.sourceNode : null;
          return typeof node === "string" ? ancestryOf(lookup, node) : new Set<string>();
        });
  return extractLayers(layersOf(frame, lookup, within), selection, lookup, ends);
}

export function extractLayers(
  { page, over }: SelectionLayers,
  selection: TextSelectionRange,
  lookup: TextSelectionSourceLookup,
  ends: SelectionEnds,
): string {
  const [start, end] =
    comparePoint(selection.anchor, selection.extent) <= 0
      ? [selection.anchor, selection.extent]
      : [selection.extent, selection.anchor];
  const reader = new SelectionSourceReader(
    over.length === 0 ? page.spans : [page, ...over.map(({ frame }) => frame)].flatMap(spansOf),
    (row) => row >= start.row && row <= end.row,
    lookup,
  );
  const take = (frame: TextSelectionFrame): TakenRow[] => {
    const rows: TakenRow[] = [];
    for (let row = start.row; row <= end.row; row += 1) {
      const left = Math.max(row === start.row ? start.column : 0, selection.left ?? 0);
      const last = row === end.row ? end.column : frame.columns - 1;
      const right = Math.min(last, selection.right ?? last);
      const units = selectionRow(frame, row)
        .units.map(({ unit }) => unit)
        .filter(
          (unit) =>
            unit.selectable &&
            unit.column + unit.width > left &&
            unit.column <= right &&
            !reader.isMasked(unit.span),
        );
      if (units.length > 0) rows.push({ units, follows: true });
    }
    return rows;
  };
  const rows = over.length === 0 ? take(page) : withCovering(take, { page, over }, lookup, ends);
  let text = "";
  let previous: SelectionUnit | undefined;
  for (const { units, follows } of rows) {
    let isFirst = true;
    for (const unit of reader.inReadingOrder(units)) {
      const tab = reader.isTab(unit.span);
      if (tab && previous?.span === unit.span) continue;
      if (previous !== undefined && previous.span !== unit.span)
        text +=
          reader.between(previous.span, unit.span) ??
          (isFirst && !follows ? "\n" : layoutGap(previous, unit, units));
      text += tab ? "\t" : reader.written(unit.span, textWithin(unit, start, end));
      previous = unit;
      isFirst = false;
    }
  }
  // An empty line of a code block is one drawn blank; no copied line ends in blanks.
  return text.replaceAll(/[ \t]+$/gmu, "");
}

const spansOf = ({ spans }: TextSelectionFrame): TextSelectionFrame["spans"] => spans;

const rowOf = ({ units }: TakenRow): number => units[0]?.row ?? 0;

/** The rows of the page with those of every box over it that is copied, where the document has it. */
function withCovering(
  take: (frame: TextSelectionFrame) => TakenRow[],
  { page, over }: SelectionLayers,
  lookup: TextSelectionSourceLookup,
  ends: SelectionEnds,
): readonly TakenRow[] {
  const pageRows = take(page);
  const paths = new Map<unknown, readonly TextSelectionStep[]>();
  const pathOf = (node: unknown): readonly TextSelectionStep[] => {
    const path =
      paths.get(node) ?? (typeof node === "string" ? lookup(node)?.path?.() : null) ?? [];
    paths.set(node, path);
    return path;
  };
  const boxes = over.flatMap(({ box, frame }) => {
    const rows = once(take(frame));
    const [first] = rows;
    if (first === undefined) return [];
    const path = pathOf(first.units[0]?.span.sourceNode);
    const at = path.findIndex((step) => step.node === box);
    return [
      { rows, row: rowOf(first), path: path.slice(0, at + 1), isHeld: holdsEnd(frame, ends) },
    ];
  });
  const nodesOf = (rows: readonly TakenRow[]) =>
    rows.flatMap(({ units }) => units.map(({ span }) => span.sourceNode));
  const held = boxes.filter(({ isHeld }) => isHeld).flatMap(({ rows }) => rows);
  const selected = Array.from(new Set(nodesOf([...pageRows, ...held])), pathOf);
  const copied = boxes
    .filter(({ path, isHeld }) => {
      if (ends === "all" || isHeld) return true;
      const orders = selected.map((other) => documentOrder(other, path));
      return orders.some((order) => order < 0) && orders.some((order) => order > 0);
    })
    .toSorted((left, right) => documentOrder(left.path, right.path));
  const placed = copied.map(({ rows, row, path }) => {
    const isBefore = ({ row: at, span }: SelectionUnit): boolean =>
      (documentOrder(pathOf(span.sourceNode), path) || at - row) < 0;
    const at = pageRows.findLastIndex(({ units }) => units.some(isBefore)) + 1;
    const [before, after, last] = [pageRows[at - 1], pageRows[at], rows.at(-1)];
    // A box clear of the rows around it stands between them as it does on screen.
    const isClear =
      (before === undefined || rowOf(before) < row) &&
      (after === undefined || last === undefined || rowOf(last) < rowOf(after));
    return { rows, at, isClear };
  });
  const all: TakenRow[] = [];
  for (const [at, pageRow] of [...pageRows, null].entries()) {
    let follows = true;
    for (const box of placed) {
      if (box.at !== at) continue;
      follows &&= box.isClear;
      for (const [index, row] of box.rows.entries())
        all.push(index === 0 ? { ...row, follows } : row);
    }
    if (pageRow !== null) all.push({ ...pageRow, follows });
  }
  return all;
}

/** Each grapheme the first time it is there: a box that stays while the page scrolls is one text. */
function once(rows: readonly TakenRow[]): readonly TakenRow[] {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    const units = row.units.filter(({ span, column }) => {
      if (typeof span.sourceStart !== "number") return true;
      const key = `${String(span.sourceNode)}:${String(span.sourceStart)}:${String(column - span.column)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return units.length === 0 ? [] : [{ ...row, units }];
  });
}

/** Whether the selection starts or ends on text of this layer. */
const holdsEnd = (frame: TextSelectionFrame, ends: SelectionEnds): boolean =>
  ends !== "all" &&
  ends.some(({ row, column }) => unitAt(selectionRow(frame, row).units, column) !== undefined);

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
