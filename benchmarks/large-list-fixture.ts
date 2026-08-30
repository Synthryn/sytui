import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";

export const LARGE_LIST_FIXTURE_REVISION = "0.1" as const;
export const LARGE_LIST_CONTROL_INTERFACE_REVISION = "0.3" as const;

export const LARGE_LIST_LOGICAL_ROWS = 10_000;
export const LARGE_LIST_STREAM_UPDATES = 40;
export const LARGE_LIST_SELECTION_MOVES = 180;
export const LARGE_LIST_POINTER_JUMP = 9_876;

export interface LargeListViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface LargeListFixture {
  readonly fixtureRevision: typeof LARGE_LIST_FIXTURE_REVISION;
  readonly controlInterfaceRevision: typeof LARGE_LIST_CONTROL_INTERFACE_REVISION;
  readonly logicalRows: typeof LARGE_LIST_LOGICAL_ROWS;
  readonly streamUpdates: typeof LARGE_LIST_STREAM_UPDATES;
  readonly selectionMoves: typeof LARGE_LIST_SELECTION_MOVES;
  readonly pointerJump: typeof LARGE_LIST_POINTER_JUMP;
  readonly overscan: number;
  readonly rowHeight: number;
  readonly initialViewport: LargeListViewport;
  readonly resizeStorm: readonly LargeListViewport[];
}

export type LargeListControlOperation =
  | Readonly<{ readonly kind: "stream"; readonly revision: number }>
  | Readonly<{ readonly kind: "move"; readonly delta: 1 }>
  | Readonly<{ readonly kind: "pointer-jump"; readonly index: typeof LARGE_LIST_POINTER_JUMP }>
  | Readonly<{ readonly kind: "resize"; readonly viewport: LargeListViewport }>;

export interface LargeListNativeFrameSpan {
  readonly id: string;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: string;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
  readonly sourceNode: string | null;
}

export type LargeListNativeFrameCell =
  | Readonly<{
      readonly kind: "empty";
      readonly spanId: null;
      readonly headOffset: null;
    }>
  | Readonly<{
      readonly kind: "head";
      readonly spanId: string;
      readonly headOffset: null;
    }>
  | Readonly<{
      readonly kind: "continuation";
      readonly spanId: string;
      readonly headOffset: number;
    }>;

export interface LargeListNativeFrameCursor {
  readonly column: number;
  readonly row: number;
  readonly visible: boolean;
  readonly shape: "bar" | "block" | "underline";
}

/** Bounded native frame data captured by an equivalent comparison control. */
export interface LargeListNativeFrameWitness {
  readonly frameId: string;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly LargeListNativeFrameSpan[];
  readonly cells: readonly LargeListNativeFrameCell[];
  readonly cursor: LargeListNativeFrameCursor | null;
}

export interface LargeListControlFrameData {
  readonly operation: string;
  readonly viewport: LargeListViewport;
  readonly streamRevision: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly materializedRows: number;
  readonly activeIndex: number;
  readonly rows: readonly LargeListControlRow[];
  readonly text: string;
  readonly nativeFrame: LargeListNativeFrameWitness;
}

/** One frame witness returned by a control implementing the fixture contract. */
export interface LargeListControlFrame extends LargeListControlFrameData {
  readonly semanticHash: string;
  readonly textHash: string;
  readonly frameHash: string;
  readonly nativeFrameHash: string;
}

export interface LargeListControlRow {
  readonly index: number;
  readonly key: string;
  readonly text: string;
}

/**
 * Stable boundary for an external comparison control.
 *
 * A control must consume the fixture operations in order, keep one persistent
 * host session for a run, and return native-frame plus semantic witnesses. A
 * model-only or test-renderer-only result is not comparable to the SyTUI host.
 * The native-frame witness is a bounded snapshot, not an attestation of the
 * process that produced it; the validator only accepts internally consistent
 * frame data at the declared viewport.
 */
export interface LargeListControlAdapter {
  readonly name: string;
  readonly boundary: "native-frame";
  readonly fixtureRevision: typeof LARGE_LIST_FIXTURE_REVISION;
  readonly controlInterfaceRevision: typeof LARGE_LIST_CONTROL_INTERFACE_REVISION;
  readonly run: (
    fixture: LargeListFixture,
    operations: readonly LargeListControlOperation[],
  ) => Promise<readonly LargeListControlFrame[]> | readonly LargeListControlFrame[];
}

/** A malformed external control cannot contribute comparison evidence. */
export class LargeListControlValidationError extends Error {
  readonly code = "SYTUI_LARGE_LIST_CONTROL_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "LargeListControlValidationError";
  }
}

const MAX_CONTROL_ADAPTER_NAME_LENGTH = 128;
const MAX_CONTROL_TEXT_LENGTH = 1_000_000;
const MAX_CONTROL_FRAMES = 4_096;
const MAX_LOGICAL_ROWS = 1_000_000;
const MAX_STREAM_UPDATES = 1_000;
const MAX_SELECTION_MOVES = 1_000;
const MAX_RESIZE_STORM = 64;
const MAX_VIEWPORT_DIMENSION = 32_768;
const MAX_MATERIALIZED_ROWS = 65_536;
const MAX_NATIVE_FRAME_CELLS = 1_000_000;
const MAX_NATIVE_FRAME_SPANS = 1_000_000;
const MAX_NATIVE_FRAME_SPAN_TEXT = 1_000_000;
const MAX_NATIVE_FRAME_SOURCE_OFFSET = 65_536;
const MAX_NATIVE_UINT64 = (1n << 64n) - 1n;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const NATIVE_UINT64_PATTERN = /^(0|[1-9][0-9]*)$/u;

interface ExpectedControlFrame {
  readonly operation: string;
  readonly viewport: LargeListViewport;
  readonly streamRevision: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly materializedStart: number;
  readonly materializedEnd: number;
  readonly activeIndex: number;
}

type UnknownRecord = { readonly [key: string]: unknown };

interface NativeFrameCellExpectation {
  readonly spanId: string;
  readonly offset: number;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function containsControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) {
      return true;
    }
  }
  return false;
}

function invalidControl(message: string): never {
  throw new LargeListControlValidationError(message);
}

function readProperty(record: UnknownRecord, key: string, label: string): unknown {
  try {
    return record[key];
  } catch {
    return invalidControl(`${label} cannot be read`);
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error && cause.message.length > 0) return cause.message.slice(0, 160);
  return "unknown adapter failure";
}

function readString(record: UnknownRecord, key: string, label: string): string {
  const value = readProperty(record, key, label);
  if (typeof value !== "string") return invalidControl(`${label}.${key} must be a string`);
  return value;
}

function readInteger(record: UnknownRecord, key: string, label: string): number {
  const value = readProperty(record, key, label);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    return invalidControl(`${label}.${key} must be a safe integer`);
  }
  return value;
}

function readViewport(value: unknown, label: string): LargeListViewport {
  if (!isRecord(value)) return invalidControl(`${label} must be an object`);
  const columns = readInteger(value, "columns", label);
  const rows = readInteger(value, "rows", label);
  if (
    columns < 1 ||
    columns > MAX_VIEWPORT_DIMENSION ||
    rows < 1 ||
    rows > MAX_VIEWPORT_DIMENSION
  ) {
    return invalidControl(`${label} must contain positive dimensions no greater than 32768`);
  }
  return Object.freeze({ columns, rows });
}

function readHash(record: UnknownRecord, key: string, label: string): string {
  const value = readString(record, key, label);
  if (!SHA256_PATTERN.test(value)) {
    return invalidControl(`${label}.${key} must be a lowercase SHA-256 hash`);
  }
  return value;
}

function readNativeUint64(
  record: UnknownRecord,
  key: string,
  label: string,
  allowZero = true,
): string {
  const value = readString(record, key, label);
  if (!NATIVE_UINT64_PATTERN.test(value)) {
    return invalidControl(`${label}.${key} must be a canonical unsigned 64-bit integer`);
  }
  const parsed = BigInt(value);
  if (parsed > MAX_NATIVE_UINT64 || (!allowZero && parsed === 0n)) {
    return invalidControl(`${label}.${key} is outside the native frame identity limit`);
  }
  return parsed.toString(10);
}

function readNullableInteger(
  record: UnknownRecord,
  key: string,
  label: string,
  maximum: number,
): number | null {
  const value = readProperty(record, key, label);
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > maximum) {
    return invalidControl(`${label}.${key} must be null or a bounded non-negative integer`);
  }
  return value;
}

function readNativeFrameCursor(
  value: unknown,
  columns: number,
  rows: number,
  label: string,
): LargeListNativeFrameCursor | null {
  if (value === null) return null;
  if (!isRecord(value)) return invalidControl(`${label} must be null or an object`);
  const column = readInteger(value, "column", label);
  const row = readInteger(value, "row", label);
  if (column < 0 || column >= columns || row < 0 || row >= rows) {
    return invalidControl(`${label} coordinates must be inside the native frame viewport`);
  }
  const visible = readProperty(value, "visible", label);
  if (typeof visible !== "boolean") return invalidControl(`${label}.visible must be a boolean`);
  const shape = readProperty(value, "shape", label);
  if (shape !== "bar" && shape !== "block" && shape !== "underline") {
    return invalidControl(`${label}.shape is unsupported`);
  }
  return Object.freeze({ column, row, shape, visible });
}

function readNativeFrame(
  value: unknown,
  expectedViewport: LargeListViewport,
  label: string,
): LargeListNativeFrameWitness {
  if (!isRecord(value)) return invalidControl(`${label} must be an object`);
  const frameId = readNativeUint64(value, "frameId", label);
  const columns = readInteger(value, "columns", label);
  const rows = readInteger(value, "rows", label);
  if (
    columns < 1 ||
    columns > MAX_VIEWPORT_DIMENSION ||
    rows < 1 ||
    rows > MAX_VIEWPORT_DIMENSION ||
    columns !== expectedViewport.columns ||
    rows !== expectedViewport.rows
  ) {
    return invalidControl(`${label} dimensions do not match the fixture viewport`);
  }
  const cellCount = columns * rows;
  if (cellCount > MAX_NATIVE_FRAME_CELLS) {
    return invalidControl(`${label} exceeds the bounded native frame cell limit`);
  }
  const spansValue = readProperty(value, "spans", label);
  const cellsValue = readProperty(value, "cells", label);
  if (!isUnknownArray(spansValue) || !isUnknownArray(cellsValue)) {
    return invalidControl(`${label} must include native spans and cells`);
  }
  if (spansValue.length > MAX_NATIVE_FRAME_SPANS) {
    return invalidControl(`${label}.spans exceeds the bounded native frame limit`);
  }
  if (cellsValue.length !== cellCount) {
    return invalidControl(`${label}.cells must cover the declared viewport`);
  }

  const spanIds = new Set<string>();
  const expectedCells: Array<NativeFrameCellExpectation | undefined> = Array.from({
    length: cellCount,
  });
  const spans: LargeListNativeFrameSpan[] = [];
  for (let index = 0; index < spansValue.length; index += 1) {
    const spanValue = spansValue[index];
    const spanLabel = `${label}.spans[${String(index)}]`;
    if (!isRecord(spanValue)) return invalidControl(`${spanLabel} must be an object`);
    const id = readNativeUint64(spanValue, "id", spanLabel);
    const row = readInteger(spanValue, "row", spanLabel);
    const column = readInteger(spanValue, "column", spanLabel);
    const width = readInteger(spanValue, "width", spanLabel);
    const text = readString(spanValue, "text", spanLabel);
    const styleId = readNativeUint64(spanValue, "styleId", spanLabel);
    const sourceStart = readNullableInteger(
      spanValue,
      "sourceStart",
      spanLabel,
      MAX_NATIVE_FRAME_SOURCE_OFFSET,
    );
    const sourceEnd = readNullableInteger(
      spanValue,
      "sourceEnd",
      spanLabel,
      MAX_NATIVE_FRAME_SOURCE_OFFSET,
    );
    const sourceNodeValue = readProperty(spanValue, "sourceNode", spanLabel);
    const sourceNode =
      sourceNodeValue === null ? null : readNativeUint64(spanValue, "sourceNode", spanLabel, false);
    if (
      row < 0 ||
      row >= rows ||
      column < 0 ||
      column >= columns ||
      width < 1 ||
      width > columns - column ||
      text.length < 1 ||
      text.length > MAX_NATIVE_FRAME_SPAN_TEXT ||
      containsControlCharacter(text) ||
      spanIds.has(id) ||
      (sourceStart === null) !== (sourceEnd === null) ||
      (sourceStart !== null && sourceEnd !== null && sourceEnd <= sourceStart)
    ) {
      return invalidControl(`${spanLabel} has invalid bounded text or identity`);
    }
    for (let offset = 0; offset < width; offset += 1) {
      const cellIndex = row * columns + column + offset;
      if (expectedCells[cellIndex] !== undefined) {
        return invalidControl(`${spanLabel} overlaps another native span`);
      }
      expectedCells[cellIndex] = Object.freeze({ spanId: id, offset });
    }
    spanIds.add(id);
    spans.push(
      Object.freeze({
        column,
        id,
        row,
        sourceEnd,
        sourceNode,
        sourceStart,
        styleId,
        text,
        width,
      }),
    );
  }

  const cells: LargeListNativeFrameCell[] = [];
  for (let index = 0; index < cellsValue.length; index += 1) {
    const cellValue = cellsValue[index];
    const cellLabel = `${label}.cells[${String(index)}]`;
    if (!isRecord(cellValue)) return invalidControl(`${cellLabel} must be an object`);
    const kind = readProperty(cellValue, "kind", cellLabel);
    const spanIdValue = readProperty(cellValue, "spanId", cellLabel);
    const headOffsetValue = readProperty(cellValue, "headOffset", cellLabel);
    const expectedCell = expectedCells[index];
    if (kind === "empty") {
      if (spanIdValue !== null || headOffsetValue !== null || expectedCell !== undefined) {
        return invalidControl(`${cellLabel} does not match its native span boundary`);
      }
      cells.push(Object.freeze({ headOffset: null, kind, spanId: null }));
      continue;
    }
    if (kind !== "head" && kind !== "continuation") {
      return invalidControl(`${cellLabel}.kind is unsupported`);
    }
    if (typeof spanIdValue !== "string") {
      return invalidControl(`${cellLabel}.spanId must identify a native span`);
    }
    const spanId = readNativeUint64(cellValue, "spanId", cellLabel);
    const headOffset =
      headOffsetValue === null ? null : readInteger(cellValue, "headOffset", cellLabel);
    if (
      expectedCell === undefined ||
      expectedCell.spanId !== spanId ||
      (kind === "head" && (expectedCell.offset !== 0 || headOffset !== null)) ||
      (kind === "continuation" && (expectedCell.offset === 0 || headOffset !== expectedCell.offset))
    ) {
      return invalidControl(`${cellLabel} does not match its native span boundary`);
    }
    if (kind === "head") {
      cells.push(Object.freeze({ headOffset: null, kind, spanId }));
    } else {
      if (headOffset === null || headOffset < 1 || headOffset > MAX_VIEWPORT_DIMENSION) {
        return invalidControl(`${cellLabel}.headOffset is outside the native frame limit`);
      }
      cells.push(Object.freeze({ headOffset, kind, spanId }));
    }
  }
  const cursor = readNativeFrameCursor(
    readProperty(value, "cursor", label),
    columns,
    rows,
    `${label}.cursor`,
  );
  return Object.freeze({
    cells: Object.freeze(cells),
    columns,
    cursor,
    frameId,
    rows,
    spans: Object.freeze(spans),
  });
}

function frameOperationName(operation: LargeListControlOperation, index: number): string {
  switch (operation.kind) {
    case "stream":
      return `stream-${String(operation.revision)}`;
    case "move":
      return `move-${String(index)}`;
    case "pointer-jump":
      return `pointer-jump-${String(operation.index)}`;
    case "resize":
      return `resize-${String(index)}-${String(operation.viewport.columns)}x${String(operation.viewport.rows)}`;
  }
}

function expectedControlFrames(
  fixture: LargeListFixture,
  operations: readonly LargeListControlOperation[],
): readonly ExpectedControlFrame[] {
  const expected: ExpectedControlFrame[] = [];
  let streamRevision = 0;
  let activeIndex = 0;
  let viewport = fixture.initialViewport;
  let moveCount = 0;
  expected.push(expectedFrame("initial", viewport, streamRevision, activeIndex, fixture));
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (operation === undefined) return invalidControl("large-list operation is missing");
    switch (operation.kind) {
      case "stream":
        streamRevision = operation.revision;
        break;
      case "move":
        moveCount += 1;
        activeIndex = Math.min(fixture.logicalRows - 1, activeIndex + operation.delta);
        break;
      case "pointer-jump":
        activeIndex = operation.index;
        break;
      case "resize":
        viewport = operation.viewport;
        break;
    }
    const checkpoint =
      (operation.kind === "stream" && operation.revision === fixture.streamUpdates) ||
      (operation.kind === "move" && moveCount === fixture.selectionMoves) ||
      operation.kind === "pointer-jump" ||
      operation.kind === "resize";
    if (checkpoint) {
      expected.push(
        expectedFrame(
          frameOperationName(operation, index),
          viewport,
          streamRevision,
          activeIndex,
          fixture,
        ),
      );
    }
  }
  return Object.freeze(expected);
}

function expectedFrame(
  operation: string,
  viewport: LargeListViewport,
  streamRevision: number,
  activeIndex: number,
  fixture: LargeListFixture,
): ExpectedControlFrame {
  const visibleCount = Math.max(1, Math.ceil(viewport.rows / fixture.rowHeight));
  const visibleStart = Math.min(activeIndex, fixture.logicalRows);
  const visibleEnd = Math.min(fixture.logicalRows, visibleStart + visibleCount);
  return Object.freeze({
    activeIndex,
    materializedEnd: Math.min(fixture.logicalRows, visibleEnd + fixture.overscan),
    materializedStart: Math.max(0, visibleStart - fixture.overscan),
    operation,
    streamRevision,
    visibleEnd,
    visibleStart,
    viewport,
  });
}

function semanticPayload(
  expected: ExpectedControlFrame,
  fixture: LargeListFixture,
  rows: readonly LargeListControlRow[],
): JsonValue {
  return {
    activeIndex: expected.activeIndex,
    listValue: `${String(expected.visibleStart + 1)}-${String(expected.visibleEnd)} of ${String(fixture.logicalRows)}`,
    rows: rows.map((row) => ({ index: row.index, key: row.key, text: row.text })),
    statusValue: String(expected.activeIndex),
    streamRevision: expected.streamRevision,
    viewport: {
      columns: expected.viewport.columns,
      rows: expected.viewport.rows,
    },
  };
}

function expectedRows(expected: ExpectedControlFrame): readonly LargeListControlRow[] {
  const rows: LargeListControlRow[] = [];
  for (let index = expected.materializedStart; index < expected.materializedEnd; index += 1) {
    rows.push(
      Object.freeze({
        index,
        key: `row-${String(index)}`,
        text: `row ${String(index)} update ${String(expected.streamRevision)}`,
      }),
    );
  }
  return Object.freeze(rows);
}

function nativeFramePayload(frame: LargeListNativeFrameWitness): JsonValue {
  return {
    cells: frame.cells.map((cell) => ({
      headOffset: cell.headOffset,
      kind: cell.kind,
      spanId: cell.spanId,
    })),
    columns: frame.columns,
    cursor:
      frame.cursor === null
        ? null
        : {
            column: frame.cursor.column,
            row: frame.cursor.row,
            shape: frame.cursor.shape,
            visible: frame.cursor.visible,
          },
    frameId: frame.frameId,
    rows: frame.rows,
    spans: frame.spans.map((span) => ({
      column: span.column,
      id: span.id,
      row: span.row,
      sourceEnd: span.sourceEnd,
      sourceNode: span.sourceNode,
      sourceStart: span.sourceStart,
      styleId: span.styleId,
      text: span.text,
      width: span.width,
    })),
  };
}

function framePayload(frame: LargeListControlFrameData): JsonValue {
  return {
    activeIndex: frame.activeIndex,
    materializedRows: frame.materializedRows,
    nativeFrame: nativeFramePayload(frame.nativeFrame),
    operation: frame.operation,
    rows: frame.rows.map((row) => ({
      index: row.index,
      key: row.key,
      text: row.text,
    })),
    streamRevision: frame.streamRevision,
    text: frame.text,
    viewport: {
      columns: frame.viewport.columns,
      rows: frame.viewport.rows,
    },
    visibleEnd: frame.visibleEnd,
    visibleStart: frame.visibleStart,
  };
}

function canonicalHash(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function containsInitialVisibleRows(text: string, rows: readonly LargeListControlRow[]): boolean {
  const requiredRows = Math.min(2, rows.length);
  for (let index = 0; index < requiredRows; index += 1) {
    const row = rows[index];
    if (row === undefined || !text.includes(row.text)) return false;
  }
  return requiredRows > 0;
}

/** Hash the exact text capture supplied by a comparison control. */
export function largeListTextHash(text: string): string {
  return sha256Text(text);
}

/** Hash the canonical native frame payload, including dimensions and cells. */
export function largeListNativeFrameHash(frame: LargeListNativeFrameWitness): string {
  return canonicalHash(nativeFramePayload(frame));
}

/** Hash the canonical logical frame payload supplied by a comparison control. */
export function largeListFrameHash(frame: LargeListControlFrameData): string {
  return canonicalHash(framePayload(frame));
}

function normalizedFrame(
  value: unknown,
  expected: ExpectedControlFrame,
  fixture: LargeListFixture,
  position: number,
): LargeListControlFrame {
  const label = `large-list control frame ${String(position)}`;
  if (!isRecord(value)) return invalidControl(`${label} must be an object`);
  const operation = readString(value, "operation", label);
  if (operation !== expected.operation) {
    return invalidControl(`${label}.operation does not match the fixture checkpoint`);
  }
  const viewport = readViewport(readProperty(value, "viewport", label), `${label}.viewport`);
  if (viewport.columns !== expected.viewport.columns || viewport.rows !== expected.viewport.rows) {
    return invalidControl(`${label}.viewport does not match the fixture`);
  }
  const streamRevision = readInteger(value, "streamRevision", label);
  const visibleStart = readInteger(value, "visibleStart", label);
  const visibleEnd = readInteger(value, "visibleEnd", label);
  const materializedRows = readInteger(value, "materializedRows", label);
  const activeIndex = readInteger(value, "activeIndex", label);
  if (
    streamRevision !== expected.streamRevision ||
    visibleStart !== expected.visibleStart ||
    visibleEnd !== expected.visibleEnd ||
    materializedRows !== expected.materializedEnd - expected.materializedStart ||
    activeIndex !== expected.activeIndex
  ) {
    return invalidControl(`${label} does not match the fixture state`);
  }

  const rowsValue = readProperty(value, "rows", label);
  if (!isUnknownArray(rowsValue) || rowsValue.length > MAX_MATERIALIZED_ROWS) {
    return invalidControl(`${label}.rows must be a bounded array`);
  }
  const expectedRowValues = expectedRows(expected);
  if (rowsValue.length !== expectedRowValues.length) {
    return invalidControl(`${label}.rows does not match the materialized range`);
  }
  const rows: LargeListControlRow[] = [];
  for (let index = 0; index < rowsValue.length; index += 1) {
    const rowValue = rowsValue[index];
    const rowLabel = `${label}.rows[${String(index)}]`;
    if (!isRecord(rowValue)) return invalidControl(`${rowLabel} must be an object`);
    const rowIndex = readInteger(rowValue, "index", rowLabel);
    const key = readString(rowValue, "key", rowLabel);
    const text = readString(rowValue, "text", rowLabel);
    const expectedRow = expectedRowValues[index];
    if (
      expectedRow === undefined ||
      rowIndex !== expectedRow.index ||
      key !== expectedRow.key ||
      text !== expectedRow.text
    ) {
      return invalidControl(`${rowLabel} identity or content does not match the fixture`);
    }
    rows.push(Object.freeze({ index: rowIndex, key, text }));
  }

  const text = readString(value, "text", label);
  if (
    text.length === 0 ||
    text.length > MAX_CONTROL_TEXT_LENGTH ||
    containsControlCharacter(text)
  ) {
    return invalidControl(`${label}.text must be bounded plain text`);
  }
  const activeRow = rows.find((row) => row.index === expected.activeIndex);
  if (activeRow === undefined || !text.includes(`> ${activeRow.text}`)) {
    return invalidControl(`${label}.text does not contain the active row`);
  }
  const visibleRows = rows.filter(
    (row) => row.index >= expected.visibleStart && row.index < expected.visibleEnd,
  );
  if (!containsInitialVisibleRows(text, visibleRows)) {
    return invalidControl(`${label}.text does not contain enough visible rows`);
  }

  const semanticHash = readHash(value, "semanticHash", label);
  const expectedSemanticHash = sha256Text(
    serializeCanonicalJson(semanticPayload(expected, fixture, rows)),
  );
  if (semanticHash !== expectedSemanticHash) {
    return invalidControl(`${label}.semanticHash does not match its semantic witness`);
  }
  const textHash = readHash(value, "textHash", label);
  const expectedTextHash = largeListTextHash(text);
  if (textHash !== expectedTextHash) {
    return invalidControl(`${label}.textHash does not match its text witness`);
  }
  const nativeFrame = readNativeFrame(
    readProperty(value, "nativeFrame", label),
    viewport,
    `${label}.nativeFrame`,
  );
  const nativeText = nativeFrame.spans.map((span) => span.text).join("");
  if (!containsInitialVisibleRows(nativeText, visibleRows)) {
    return invalidControl(`${label}.nativeFrame does not contain enough visible rows`);
  }
  const frameHash = readHash(value, "frameHash", label);
  const frameData: LargeListControlFrameData = Object.freeze({
    activeIndex,
    materializedRows,
    nativeFrame,
    operation,
    rows: Object.freeze(rows),
    streamRevision,
    text,
    viewport,
    visibleEnd,
    visibleStart,
  });
  if (frameHash !== largeListFrameHash(frameData)) {
    return invalidControl(`${label}.frameHash does not match its frame witness`);
  }
  const nativeFrameHash = readHash(value, "nativeFrameHash", label);
  if (nativeFrameHash !== largeListNativeFrameHash(nativeFrame)) {
    return invalidControl(`${label}.nativeFrameHash does not match its native frame witness`);
  }
  return Object.freeze({
    ...frameData,
    frameHash,
    nativeFrameHash,
    semanticHash,
    textHash,
  });
}

/** Validate the external control metadata before invoking its implementation. */
export function validateLargeListControlAdapter(
  adapter: unknown,
  fixture: LargeListFixture = LARGE_LIST_FIXTURE,
): asserts adapter is LargeListControlAdapter {
  validateLargeListFixture(fixture);
  if (!isRecord(adapter)) return invalidControl("large-list control adapter must be an object");
  const name = readString(adapter, "name", "large-list control adapter");
  if (name.trim().length === 0 || name.length > MAX_CONTROL_ADAPTER_NAME_LENGTH) {
    return invalidControl("large-list control adapter name must be non-empty and bounded");
  }
  if (readProperty(adapter, "boundary", "large-list control adapter") !== "native-frame") {
    return invalidControl("large-list control adapter boundary must be native-frame");
  }
  if (
    readProperty(adapter, "fixtureRevision", "large-list control adapter") !==
    LARGE_LIST_FIXTURE_REVISION
  ) {
    return invalidControl("large-list control adapter fixture revision is unsupported");
  }
  if (
    readProperty(adapter, "controlInterfaceRevision", "large-list control adapter") !==
    LARGE_LIST_CONTROL_INTERFACE_REVISION
  ) {
    return invalidControl("large-list control adapter interface revision is unsupported");
  }
  if (typeof readProperty(adapter, "run", "large-list control adapter") !== "function") {
    return invalidControl("large-list control adapter must provide a run function");
  }
}

/**
 * Validate all external witnesses and return an immutable normalized copy.
 *
 * The adapter must provide the same ten checkpoints as the SyTUI host:
 * initial, final stream, final move, pointer jump, and every resize.
 */
export function validateLargeListControlFrames(
  frames: unknown,
  fixture: LargeListFixture = LARGE_LIST_FIXTURE,
): readonly LargeListControlFrame[] {
  validateLargeListFixture(fixture);
  const operations = largeListControlOperations(fixture);
  return normalizeLargeListControlFrames(frames, fixture, operations);
}

/** Run and validate one persistent external comparison control. */
export async function runLargeListControlAdapter(
  adapter: unknown,
  fixture: LargeListFixture = LARGE_LIST_FIXTURE,
): Promise<readonly LargeListControlFrame[]> {
  const stableFixture = snapshotLargeListFixture(fixture);
  validateLargeListControlAdapter(adapter, stableFixture);
  const operations = largeListControlOperations(stableFixture);
  let candidate: unknown;
  try {
    candidate = await adapter.run(stableFixture, operations);
  } catch (cause: unknown) {
    throw new LargeListControlValidationError(
      `large-list control run failed: ${describeCause(cause)}`,
    );
  }
  return normalizeLargeListControlFrames(candidate, stableFixture, operations);
}

function normalizeLargeListControlFrames(
  frames: unknown,
  fixture: LargeListFixture,
  operations: readonly LargeListControlOperation[],
): readonly LargeListControlFrame[] {
  if (!Array.isArray(frames) || frames.length > MAX_CONTROL_FRAMES) {
    return invalidControl(`large-list control must return at most ${MAX_CONTROL_FRAMES} frames`);
  }
  const expected = expectedControlFrames(fixture, operations);
  if (frames.length !== expected.length) {
    return invalidControl(
      `large-list control must return exactly ${String(expected.length)} checkpoints`,
    );
  }
  const normalized: LargeListControlFrame[] = [];
  for (let index = 0; index < expected.length; index += 1) {
    const expectedFrameValue = expected[index];
    if (expectedFrameValue === undefined) return invalidControl("large-list checkpoint is missing");
    normalized.push(normalizedFrame(frames[index], expectedFrameValue, fixture, index));
  }
  return Object.freeze(normalized);
}

function snapshotLargeListFixture(fixture: LargeListFixture): LargeListFixture {
  validateLargeListFixture(fixture);
  const initialViewport = readViewport(
    fixture.initialViewport,
    "large-list fixture initial viewport",
  );
  const resizeStorm = fixture.resizeStorm.map((viewport) =>
    readViewport(viewport, "large-list fixture resize viewport"),
  );
  return Object.freeze({
    controlInterfaceRevision: fixture.controlInterfaceRevision,
    fixtureRevision: fixture.fixtureRevision,
    initialViewport,
    logicalRows: fixture.logicalRows,
    overscan: fixture.overscan,
    pointerJump: fixture.pointerJump,
    resizeStorm: Object.freeze(resizeStorm),
    rowHeight: fixture.rowHeight,
    selectionMoves: fixture.selectionMoves,
    streamUpdates: fixture.streamUpdates,
  });
}

export function createLargeListFixture(): LargeListFixture {
  return Object.freeze({
    controlInterfaceRevision: LARGE_LIST_CONTROL_INTERFACE_REVISION,
    fixtureRevision: LARGE_LIST_FIXTURE_REVISION,
    initialViewport: Object.freeze({ columns: 80, rows: 24 }),
    logicalRows: LARGE_LIST_LOGICAL_ROWS,
    overscan: 2,
    pointerJump: LARGE_LIST_POINTER_JUMP,
    resizeStorm: Object.freeze([
      Object.freeze({ columns: 64, rows: 20 }),
      Object.freeze({ columns: 48, rows: 16 }),
      Object.freeze({ columns: 32, rows: 12 }),
      Object.freeze({ columns: 20, rows: 8 }),
      Object.freeze({ columns: 20, rows: 12 }),
      Object.freeze({ columns: 80, rows: 24 }),
    ]),
    rowHeight: 1,
    selectionMoves: LARGE_LIST_SELECTION_MOVES,
    streamUpdates: LARGE_LIST_STREAM_UPDATES,
  });
}

export const LARGE_LIST_FIXTURE = createLargeListFixture();

export function largeListControlOperations(
  fixture: LargeListFixture = LARGE_LIST_FIXTURE,
): readonly LargeListControlOperation[] {
  validateLargeListFixture(fixture);
  const operations: LargeListControlOperation[] = [];
  for (let revision = 1; revision <= fixture.streamUpdates; revision += 1) {
    operations.push(Object.freeze({ kind: "stream", revision }));
  }
  for (let move = 0; move < fixture.selectionMoves; move += 1) {
    operations.push(Object.freeze({ delta: 1 as const, kind: "move" }));
  }
  operations.push(Object.freeze({ index: fixture.pointerJump, kind: "pointer-jump" }));
  for (const viewport of fixture.resizeStorm) {
    operations.push(Object.freeze({ kind: "resize", viewport }));
  }
  return Object.freeze(operations);
}

export function validateLargeListFixture(fixture: unknown): asserts fixture is LargeListFixture {
  if (!isRecord(fixture)) {
    throw new Error("large-list fixture must be an object");
  }
  if (
    readProperty(fixture, "fixtureRevision", "large-list fixture") !== LARGE_LIST_FIXTURE_REVISION
  ) {
    throw new Error("large-list fixture revision is unsupported");
  }
  if (
    readProperty(fixture, "controlInterfaceRevision", "large-list fixture") !==
    LARGE_LIST_CONTROL_INTERFACE_REVISION
  ) {
    throw new Error("large-list control interface revision is unsupported");
  }
  const logicalRows = readInteger(fixture, "logicalRows", "large-list fixture");
  if (logicalRows < LARGE_LIST_LOGICAL_ROWS || logicalRows > MAX_LOGICAL_ROWS) {
    throw new Error("large-list fixture must contain at least 10,000 logical rows");
  }
  const streamUpdates = readInteger(fixture, "streamUpdates", "large-list fixture");
  if (streamUpdates < LARGE_LIST_STREAM_UPDATES || streamUpdates > MAX_STREAM_UPDATES) {
    throw new Error("large-list fixture must include 40 streaming updates");
  }
  const selectionMoves = readInteger(fixture, "selectionMoves", "large-list fixture");
  if (selectionMoves < LARGE_LIST_SELECTION_MOVES || selectionMoves > MAX_SELECTION_MOVES) {
    throw new Error("large-list fixture must include 180 selection moves");
  }
  const pointerJump = readInteger(fixture, "pointerJump", "large-list fixture");
  if (pointerJump !== LARGE_LIST_POINTER_JUMP || pointerJump >= logicalRows) {
    throw new Error("large-list fixture pointer jump must target row 9,876");
  }
  const overscan = readInteger(fixture, "overscan", "large-list fixture");
  if (overscan < 0 || overscan > 1_024) {
    throw new Error("large-list fixture overscan must be a bounded non-negative integer");
  }
  const rowHeight = readInteger(fixture, "rowHeight", "large-list fixture");
  if (rowHeight < 1 || rowHeight > 1_024) {
    throw new Error("large-list fixture row height must be a bounded positive integer");
  }
  const initialViewport = readViewport(
    readProperty(fixture, "initialViewport", "large-list fixture"),
    "large-list fixture initial viewport",
  );
  const resizeStormValue = readProperty(fixture, "resizeStorm", "large-list fixture");
  if (
    !isUnknownArray(resizeStormValue) ||
    resizeStormValue.length < 6 ||
    resizeStormValue.length > MAX_RESIZE_STORM
  ) {
    throw new Error("large-list fixture must include between six and 64 resizes");
  }
  const viewports = [
    initialViewport,
    ...resizeStormValue.map((viewport) =>
      readViewport(viewport, "large-list fixture resize viewport"),
    ),
  ];
  for (const viewport of viewports) {
    const visibleRows = Math.max(1, Math.ceil(viewport.rows / rowHeight));
    if (visibleRows + overscan * 2 > MAX_MATERIALIZED_ROWS) {
      throw new Error("large-list fixture materialized rows exceed the bounded limit");
    }
  }
  if (
    !viewports.some((viewport) => viewport.columns === 20) ||
    resizeStormValue.some((viewport) => !isRecord(viewport))
  ) {
    throw new Error("large-list fixture must include six resizes and a 20-column viewport");
  }
}
