import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";

export const LARGE_LIST_FIXTURE_REVISION = "0.1" as const;
export const LARGE_LIST_CONTROL_INTERFACE_REVISION = "0.2" as const;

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

/** One frame witness returned by a control implementing the fixture contract. */
export interface LargeListControlFrame {
  readonly operation: string;
  readonly viewport: LargeListViewport;
  readonly streamRevision: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
  readonly materializedRows: number;
  readonly activeIndex: number;
  readonly rows: readonly LargeListControlRow[];
  readonly semanticHash: string;
  readonly frameHash: string;
  readonly nativeFrameHash: string;
  readonly text: string;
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
const MAX_CONTROL_HASH_LENGTH = 256;
const MAX_CONTROL_FRAMES = 4_096;
const MAX_LOGICAL_ROWS = 1_000_000;
const MAX_STREAM_UPDATES = 1_000;
const MAX_SELECTION_MOVES = 1_000;
const MAX_RESIZE_STORM = 64;
const MAX_VIEWPORT_DIMENSION = 32_768;
const MAX_MATERIALIZED_ROWS = 65_536;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;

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

function containsHashControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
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

function readWitnessHash(record: UnknownRecord, key: string, label: string): string {
  const value = readString(record, key, label);
  if (
    value.length === 0 ||
    value.length > MAX_CONTROL_HASH_LENGTH ||
    containsHashControlCharacter(value)
  ) {
    return invalidControl(`${label}.${key} must be a bounded non-empty hash`);
  }
  return value;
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

  const semanticHash = readHash(value, "semanticHash", label);
  const expectedSemanticHash = sha256Text(
    serializeCanonicalJson(semanticPayload(expected, fixture, rows)),
  );
  if (semanticHash !== expectedSemanticHash) {
    return invalidControl(`${label}.semanticHash does not match its semantic witness`);
  }
  const frameHash = readHash(value, "frameHash", label);
  const nativeFrameHash = readWitnessHash(value, "nativeFrameHash", label);
  return Object.freeze({
    activeIndex,
    frameHash,
    materializedRows,
    nativeFrameHash,
    operation,
    rows: Object.freeze(rows),
    semanticHash,
    streamRevision,
    text,
    viewport,
    visibleEnd,
    visibleStart,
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

export function validateLargeListFixture(fixture: LargeListFixture): void {
  if (!isRecord(fixture)) {
    throw new Error("large-list fixture must be an object");
  }
  if (fixture.fixtureRevision !== LARGE_LIST_FIXTURE_REVISION) {
    throw new Error("large-list fixture revision is unsupported");
  }
  if (fixture.controlInterfaceRevision !== LARGE_LIST_CONTROL_INTERFACE_REVISION) {
    throw new Error("large-list control interface revision is unsupported");
  }
  if (
    !Number.isSafeInteger(fixture.logicalRows) ||
    fixture.logicalRows < LARGE_LIST_LOGICAL_ROWS ||
    fixture.logicalRows > MAX_LOGICAL_ROWS
  ) {
    throw new Error("large-list fixture must contain at least 10,000 logical rows");
  }
  if (
    !Number.isSafeInteger(fixture.streamUpdates) ||
    fixture.streamUpdates < LARGE_LIST_STREAM_UPDATES ||
    fixture.streamUpdates > MAX_STREAM_UPDATES
  ) {
    throw new Error("large-list fixture must include 40 streaming updates");
  }
  if (
    !Number.isSafeInteger(fixture.selectionMoves) ||
    fixture.selectionMoves < LARGE_LIST_SELECTION_MOVES ||
    fixture.selectionMoves > MAX_SELECTION_MOVES
  ) {
    throw new Error("large-list fixture must include 180 selection moves");
  }
  if (
    !Number.isSafeInteger(fixture.pointerJump) ||
    fixture.pointerJump !== LARGE_LIST_POINTER_JUMP ||
    fixture.pointerJump >= fixture.logicalRows
  ) {
    throw new Error("large-list fixture pointer jump must target row 9,876");
  }
  if (!Number.isSafeInteger(fixture.overscan) || fixture.overscan < 0 || fixture.overscan > 1_024) {
    throw new Error("large-list fixture overscan must be a bounded non-negative integer");
  }
  if (
    !Number.isSafeInteger(fixture.rowHeight) ||
    fixture.rowHeight < 1 ||
    fixture.rowHeight > 1_024
  ) {
    throw new Error("large-list fixture row height must be a bounded positive integer");
  }
  const initialViewport = readViewport(
    fixture.initialViewport,
    "large-list fixture initial viewport",
  );
  if (
    !Array.isArray(fixture.resizeStorm) ||
    fixture.resizeStorm.length < 6 ||
    fixture.resizeStorm.length > MAX_RESIZE_STORM
  ) {
    throw new Error("large-list fixture must include between six and 64 resizes");
  }
  const viewports = [
    initialViewport,
    ...fixture.resizeStorm.map((viewport) =>
      readViewport(viewport, "large-list fixture resize viewport"),
    ),
  ];
  for (const viewport of viewports) {
    const visibleRows = Math.max(1, Math.ceil(viewport.rows / fixture.rowHeight));
    if (visibleRows + fixture.overscan * 2 > MAX_MATERIALIZED_ROWS) {
      throw new Error("large-list fixture materialized rows exceed the bounded limit");
    }
  }
  if (
    !viewports.some((viewport) => viewport.columns === 20) ||
    fixture.resizeStorm.some((viewport) => !isRecord(viewport))
  ) {
    throw new Error("large-list fixture must include six resizes and a 20-column viewport");
  }
}
