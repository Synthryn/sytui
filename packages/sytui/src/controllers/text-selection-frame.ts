import { graphemeMetrics } from "./text-input-graphemes.ts";
import { isUnicodeProfileId, type UnicodeProfileId } from "../core/index.ts";

export interface TextSelectionFrame {
  /** Canonical profile that produced all span widths in this frame. */
  readonly unicodeProfile: UnicodeProfileId;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly TextSelectionSpan[];
  /** Optional native cell table used to validate span/cell identity. */
  readonly cells?: readonly TextSelectionCell[];
}

export interface TextSelectionSpan {
  readonly id?: string;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  /** Omitted spans remain selectable for renderer-neutral/headless frames. */
  readonly selectable?: boolean;
  readonly selected?: boolean;
  /** Renderer-wide selection state, distinct from source/widget selection. */
  readonly rendererSelected?: boolean;
}

export interface TextSelectionCell {
  readonly kind: "empty" | "head" | "continuation";
  readonly spanId: string | null;
  readonly headOffset: number | null;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly rendererSelected?: boolean;
}

const MAX_SELECTION_COLUMNS = 32_768;
const MAX_SELECTION_ROWS = 1_000_000;
const MAX_SELECTION_CELLS = 1_000_000;
const MAX_SELECTION_SPANS = MAX_SELECTION_CELLS;
const MAX_SELECTION_TEXT_BYTES = 65_536;
const MAX_SELECTION_TEXT_UNITS = 1_000_000;
const EMPTY_CELL: TextSelectionCell = Object.freeze({
  kind: "empty",
  spanId: null,
  headOffset: null,
  selectable: false,
  selected: false,
  rendererSelected: false,
});
interface ExpectedCell {
  readonly span: TextSelectionSpan;
  readonly offset: number;
}

export function normalizeFrame(frame: TextSelectionFrame | null): TextSelectionFrame | null {
  if (frame === null) return null;
  if (!boundedFrameShape(frame)) {
    throw new TypeError("text selection frame must contain bounded dimensions and spans");
  }
  if (!isUnicodeProfileId(frame.unicodeProfile)) {
    throw new TypeError("text selection frame Unicode profile is unsupported");
  }
  const cellCount = frame.columns * frame.rows;
  if (cellCount > MAX_SELECTION_CELLS) {
    throw new RangeError("text selection frame exceeds the native cell limit");
  }
  if (frame.spans.length > MAX_SELECTION_SPANS) {
    throw new RangeError("text selection frame exceeds the native span limit");
  }
  const budget: SelectionFrameBudget = { textBytes: 0, textUnits: 0, spanCells: 0 };
  for (let index = 0; index < frame.spans.length; index += 1) {
    const span = frame.spans[index];
    if (span === undefined) {
      throw new RangeError(`text selection span ${String(index)} is outside its frame`);
    }
    validateSpanBudget(span, index, frame.columns, frame.rows, budget);
  }
  const spans = frame.spans.map((span, index) =>
    normalizeSpan(span, index, frame.columns, frame.rows, frame.unicodeProfile),
  );
  spans.sort((left, right) => left.row - right.row || left.column - right.column);
  rejectOverlappingSpans(spans);
  const cells =
    frame.cells === undefined
      ? undefined
      : normalizeCells(frame.cells, spans, frame.columns, cellCount);
  return Object.freeze({
    unicodeProfile: frame.unicodeProfile,
    columns: frame.columns,
    rows: frame.rows,
    spans: Object.freeze(spans),
    ...(cells === undefined ? {} : { cells }),
  });
}

function boundedFrameShape(frame: TextSelectionFrame): boolean {
  return (
    typeof frame === "object" &&
    Number.isSafeInteger(frame.columns) &&
    Number.isSafeInteger(frame.rows) &&
    frame.columns >= 1 &&
    frame.rows >= 1 &&
    frame.columns <= MAX_SELECTION_COLUMNS &&
    frame.rows <= MAX_SELECTION_ROWS &&
    Array.isArray(frame.spans)
  );
}

interface SelectionFrameBudget {
  textBytes: number;
  textUnits: number;
  spanCells: number;
}

function validateSpanBudget(
  span: TextSelectionSpan,
  index: number,
  columns: number,
  rows: number,
  budget: SelectionFrameBudget,
): void {
  if (!validSpanShape(span, columns, rows)) {
    throw new RangeError(`text selection span ${String(index)} is outside its frame`);
  }
  const textUnits = span.text.length;
  const textBytes = utf8ByteLength(span.text);
  if (budget.textBytes > MAX_SELECTION_TEXT_BYTES - textBytes) {
    throw new RangeError("text selection frame exceeds the native text limit");
  }
  if (budget.textUnits > MAX_SELECTION_TEXT_UNITS - textUnits) {
    throw new RangeError("text selection frame exceeds the native text-unit limit");
  }
  if (budget.spanCells > MAX_SELECTION_CELLS - span.width) {
    throw new RangeError("text selection frame exceeds the native cell limit");
  }
  budget.textBytes += textBytes;
  budget.textUnits += textUnits;
  budget.spanCells += span.width;
}

function normalizeSpan(
  span: TextSelectionSpan,
  index: number,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
): TextSelectionSpan {
  const metrics = graphemeMetrics(span.text, profile);
  const measuredWidth = metrics.widths.reduce((total, width) => total + width, 0);
  if (metrics.widths.length === 0 || measuredWidth !== span.width) {
    throw new RangeError(
      `text selection span ${String(index)} does not have a grapheme-width bijection`,
    );
  }
  return Object.freeze({
    ...(span.id === undefined ? {} : { id: span.id }),
    row: span.row,
    column: span.column,
    width: span.width,
    text: span.text,
    selectable: span.selectable !== false,
    selected: span.selected === true,
    rendererSelected: span.rendererSelected === true,
  });
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function validSpanShape(span: TextSelectionSpan, columns: number, rows: number): boolean {
  return (
    span !== null &&
    typeof span === "object" &&
    Number.isSafeInteger(span.row) &&
    Number.isSafeInteger(span.column) &&
    Number.isSafeInteger(span.width) &&
    span.row >= 0 &&
    span.row < rows &&
    span.column >= 0 &&
    span.column < columns &&
    span.width >= 1 &&
    span.width <= columns - span.column &&
    typeof span.text === "string" &&
    span.text.length > 0 &&
    (span.id === undefined || validId(span.id)) &&
    (span.selectable === undefined || typeof span.selectable === "boolean") &&
    (span.selected === undefined || typeof span.selected === "boolean") &&
    (span.rendererSelected === undefined || typeof span.rendererSelected === "boolean") &&
    !(span.rendererSelected === true && (span.selectable === false || span.selected !== true))
  );
}

function validId(id: string): boolean {
  return typeof id === "string" && id.length > 0 && id.length <= 64;
}

function rejectOverlappingSpans(spans: readonly TextSelectionSpan[]): void {
  for (let index = 1; index < spans.length; index += 1) {
    const previous = spans[index - 1];
    const current = spans[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      previous.row === current.row &&
      previous.column + previous.width > current.column
    ) {
      throw new RangeError("text selection frame contains overlapping spans");
    }
  }
}

function normalizeCells(
  cells: readonly TextSelectionCell[],
  spans: readonly TextSelectionSpan[],
  columns: number,
  cellCount: number,
): readonly TextSelectionCell[] {
  if (cells.length !== cellCount) {
    throw new RangeError("text selection frame cell table does not cover its viewport");
  }
  const expected = expectedCells(spans, columns);
  const byId = spanIds(spans);
  const normalized = cells.map((cell, index) =>
    normalizeCell(cell, index, expected.get(index), byId),
  );
  return Object.freeze(normalized);
}

function expectedCells(
  spans: readonly TextSelectionSpan[],
  columns: number,
): Map<number, ExpectedCell> {
  const expected = new Map<number, ExpectedCell>();
  for (const span of spans) {
    for (let offset = 0; offset < span.width; offset += 1) {
      expected.set(span.row * columns + span.column + offset, { span, offset });
    }
  }
  return expected;
}

function spanIds(spans: readonly TextSelectionSpan[]): Map<string, TextSelectionSpan> {
  const byId = new Map<string, TextSelectionSpan>();
  for (const span of spans) {
    if (span.id === undefined || byId.has(span.id)) {
      throw new RangeError("text selection spans must have unique cell IDs");
    }
    byId.set(span.id, span);
  }
  return byId;
}

function normalizeCell(
  cell: TextSelectionCell,
  index: number,
  expectedCell: ExpectedCell | undefined,
  byId: ReadonlyMap<string, TextSelectionSpan>,
): TextSelectionCell {
  if (!validCellShape(cell)) {
    throw new RangeError(`text selection cell ${String(index)} is invalid`);
  }
  const selectable = cell.selectable === true;
  const selected = cell.selected === true;
  const rendererSelected = cell.rendererSelected === true;
  if (expectedCell === undefined) {
    if (
      cell.kind !== "empty" ||
      cell.spanId !== null ||
      cell.headOffset !== null ||
      selectable ||
      selected ||
      rendererSelected
    ) {
      throw new RangeError(`text selection cell ${String(index)} claims an unused position`);
    }
  } else if (!cellMatchesSpan(cell, expectedCell, byId, selectable, selected, rendererSelected)) {
    throw new RangeError(`text selection cell ${String(index)} does not match its span`);
  }
  if (expectedCell === undefined) return EMPTY_CELL;
  return Object.freeze({
    kind: cell.kind,
    spanId: cell.spanId,
    headOffset: cell.headOffset,
    selectable,
    selected,
    rendererSelected,
  });
}

function validCellShape(cell: TextSelectionCell): boolean {
  return (
    cell !== null &&
    typeof cell === "object" &&
    (cell.kind === "empty" || cell.kind === "head" || cell.kind === "continuation") &&
    (cell.spanId === null || typeof cell.spanId === "string") &&
    (cell.headOffset === null || (Number.isSafeInteger(cell.headOffset) && cell.headOffset >= 1)) &&
    (cell.selectable === undefined || typeof cell.selectable === "boolean") &&
    (cell.selected === undefined || typeof cell.selected === "boolean") &&
    (cell.rendererSelected === undefined || typeof cell.rendererSelected === "boolean") &&
    !(cell.rendererSelected === true && (cell.selectable !== true || cell.selected !== true))
  );
}

function cellMatchesSpan(
  cell: TextSelectionCell,
  expectedCell: ExpectedCell,
  byId: ReadonlyMap<string, TextSelectionSpan>,
  selectable: boolean,
  selected: boolean,
  rendererSelected: boolean,
): boolean {
  const expectedSpan = expectedCell.span;
  const expectedKind = expectedCell.offset === 0 ? "head" : "continuation";
  return (
    cell.kind === expectedKind &&
    cell.spanId !== null &&
    byId.get(cell.spanId) === expectedSpan &&
    (expectedKind === "head"
      ? cell.headOffset === null
      : cell.headOffset === expectedCell.offset) &&
    selectable === (expectedSpan.selectable === true) &&
    selected === (expectedSpan.selected === true) &&
    rendererSelected === (expectedSpan.rendererSelected === true)
  );
}
