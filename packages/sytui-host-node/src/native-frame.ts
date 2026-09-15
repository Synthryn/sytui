import { NativeLoaderError } from "./native.ts";

export type NativeFrameFailure = (message: string, artifactPath: string) => Error;

export interface NativeFrameSpan {
  readonly id: string;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: string;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
  readonly sourceNode: string | null;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly rendererSelected?: boolean;
}

export interface NativeFrameCell {
  readonly kind: "empty" | "head" | "continuation";
  readonly spanId: string | null;
  readonly headOffset: number | null;
  readonly styleId: string;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly rendererSelected?: boolean;
}

export interface NativeFrameCursor {
  readonly column: number;
  readonly row: number;
  readonly visible: boolean;
  readonly shape: "bar" | "block" | "underline";
}

/** Bounded screen/cell data captured after native composition and output admission. */
export interface NativeFrameSnapshot {
  readonly frameHash: string;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly NativeFrameSpan[];
  readonly cells: readonly NativeFrameCell[];
  readonly cursor: NativeFrameCursor | null;
}

const MAX_NATIVE_FRAME_DIMENSION = 32_768;
const MAX_NATIVE_FRAME_CELLS = 1_000_000;
const MAX_NATIVE_FRAME_SPAN_TEXT = 1_000_000;
const MAX_NATIVE_FRAME_SOURCE_OFFSET = 65_536;
const MAX_NATIVE_UINT64 = (1n << 64n) - 1n;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nativeFrameUint64(
  value: unknown,
  label: string,
  artifactPath: string,
  allowZero = true,
): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} must be a canonical unsigned 64-bit integer`,
      artifactPath,
    );
  }
  const parsed = BigInt(value);
  if (parsed > MAX_NATIVE_UINT64 || (!allowZero && parsed === 0n)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is out of range`,
      artifactPath,
    );
  }
  return parsed.toString(10);
}

function nativeFrameDimension(value: unknown, label: string, artifactPath: string): number {
  if (!isSafeCount(value) || value < 1 || value > MAX_NATIVE_FRAME_DIMENSION) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the native frame dimension limit`,
      artifactPath,
    );
  }
  return value;
}

export function nativeFrameSnapshot(
  value: unknown,
  artifactPath: string,
): NativeFrameSnapshot | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid native frame snapshot",
      artifactPath,
    );
  }
  const frameHash = nativeFrameUint64(
    value.frame_hash ?? value.frameHash,
    "native frame hash",
    artifactPath,
  );
  const columns = nativeFrameDimension(value.columns, "native frame columns", artifactPath);
  const rows = nativeFrameDimension(value.rows, "native frame rows", artifactPath);
  const spansValue = value.spans;
  const cellsValue = value.cells;
  if (!Array.isArray(spansValue) || !Array.isArray(cellsValue)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned incomplete native frame tables",
      artifactPath,
    );
  }
  const cellCount = columns * rows;
  if (cellCount > MAX_NATIVE_FRAME_CELLS || cellsValue.length !== cellCount) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid native frame cell count",
      artifactPath,
    );
  }
  if (spansValue.length > MAX_NATIVE_FRAME_CELLS) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned too many native frame spans",
      artifactPath,
    );
  }
  const spanIds = new Set<string>();
  const spans = spansValue.map((entry: unknown, index: number) =>
    nativeFrameSpan(entry, index, columns, rows, spanIds, artifactPath),
  );
  const cells = cellsValue.map((entry: unknown, index: number) =>
    nativeFrameCell(entry, index, spanIds, artifactPath),
  );
  validateNativeFrameBijection(spans, cells, columns, rows, artifactPath);
  const cursor = nativeFrameCursor(value.cursor, columns, rows, artifactPath);
  return Object.freeze({
    frameHash,
    columns,
    rows,
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
    cursor,
  });
}

interface ExpectedNativeFrameCell {
  readonly spanId: string;
  readonly offset: number;
  readonly styleId: string;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly rendererSelected: boolean;
}

interface NativeFrameSelectionMetadata {
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly rendererSelected: boolean;
}

/** Ensure the native span table and complete cell table describe one grid. */
function validateNativeFrameBijection(
  spans: readonly NativeFrameSpan[],
  cells: readonly NativeFrameCell[],
  columns: number,
  rows: number,
  artifactPath: string,
): void {
  const expected = new Map<number, ExpectedNativeFrameCell>();
  for (const span of spans) {
    for (let offset = 0; offset < span.width; offset += 1) {
      const index = span.row * columns + span.column + offset;
      if (expected.has(index)) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          `native frame span ${span.id} overlaps another span`,
          artifactPath,
        );
      }
      expected.set(
        index,
        Object.freeze({
          spanId: span.id,
          offset,
          selectable: span.selectable === true,
          selected: span.selected === true,
          rendererSelected: span.rendererSelected === true,
          styleId: span.styleId,
        }),
      );
    }
  }
  if (cells.length !== columns * rows) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame cell table does not cover its declared viewport",
      artifactPath,
    );
  }
  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index];
    if (cell === undefined) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame cell ${index} is missing`,
        artifactPath,
      );
    }
    const expectedCell = expected.get(index);
    if (expectedCell === undefined) {
      if (
        cell.kind !== "empty" ||
        cell.spanId !== null ||
        cell.headOffset !== null ||
        cell.selectable ||
        cell.selected ||
        cell.rendererSelected
      ) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
          `native frame cell ${index} claims an unused span position`,
          artifactPath,
        );
      }
      continue;
    }
    const expectedKind = expectedCell.offset === 0 ? "head" : "continuation";
    if (
      cell.kind !== expectedKind ||
      cell.spanId !== expectedCell.spanId ||
      cell.styleId !== expectedCell.styleId ||
      cell.selectable !== expectedCell.selectable ||
      cell.selected !== expectedCell.selected ||
      cell.rendererSelected !== expectedCell.rendererSelected ||
      (expectedKind === "head" ? cell.headOffset !== null : cell.headOffset !== expectedCell.offset)
    ) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame cell ${index} does not match its span boundary`,
        artifactPath,
      );
    }
  }
}

function nativeFrameSpan(
  value: unknown,
  index: number,
  columns: number,
  rows: number,
  spanIds: Set<string>,
  artifactPath: string,
): NativeFrameSpan {
  if (!isRecord(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native frame span ${index} is not an object`,
      artifactPath,
    );
  }
  const id = nativeFrameUint64(value.id, `native frame span ${index} ID`, artifactPath);
  const row = nativeFrameCoordinate(
    value.row,
    rows,
    `native frame span ${index} row`,
    artifactPath,
  );
  const column = nativeFrameCoordinate(
    value.column,
    columns,
    `native frame span ${index} column`,
    artifactPath,
  );
  const width = value.width;
  const text = value.text;
  const styleId = nativeFrameUint64(
    value.style_id ?? value.styleId ?? "0",
    `native frame span ${index} style ID`,
    artifactPath,
  );
  const sourceStart = nativeFrameNullableOffset(
    value.source_start ?? value.sourceStart ?? null,
    `native frame span ${index} source start`,
    artifactPath,
  );
  const sourceEnd = nativeFrameNullableOffset(
    value.source_end ?? value.sourceEnd ?? null,
    `native frame span ${index} source end`,
    artifactPath,
  );
  const sourceNodeValue = value.source_node ?? value.sourceNode ?? null;
  const sourceNode =
    sourceNodeValue === null || sourceNodeValue === undefined
      ? null
      : nativeFrameUint64(
          sourceNodeValue,
          `native frame span ${index} source node`,
          artifactPath,
          false,
        );
  const { selectable, selected, rendererSelected } = nativeFrameSelectionMetadata(
    value,
    `native frame span ${index}`,
    artifactPath,
  );
  if (
    !isSafeCount(width) ||
    width < 1 ||
    width > columns - column ||
    typeof text !== "string" ||
    text.length < 1 ||
    text.length > MAX_NATIVE_FRAME_SPAN_TEXT ||
    spanIds.has(id) ||
    (sourceStart === null) !== (sourceEnd === null) ||
    (sourceStart !== null && sourceEnd !== null && sourceEnd <= sourceStart)
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native frame span ${index} has invalid bounded text or identity`,
      artifactPath,
    );
  }
  spanIds.add(id);
  return Object.freeze({
    id,
    row,
    column,
    width,
    text,
    styleId,
    sourceStart,
    sourceEnd,
    sourceNode,
    selectable,
    selected,
    rendererSelected,
  });
}

function nativeFrameNullableOffset(
  value: unknown,
  label: string,
  artifactPath: string,
): number | null {
  if (value === null || value === undefined) return null;
  if (!isSafeCount(value) || value > MAX_NATIVE_FRAME_SOURCE_OFFSET) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the native source offset limit`,
      artifactPath,
    );
  }
  return value;
}

function nativeFrameCell(
  value: unknown,
  index: number,
  spanIds: ReadonlySet<string>,
  artifactPath: string,
): NativeFrameCell {
  if (!isRecord(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native frame cell ${index} is not an object`,
      artifactPath,
    );
  }
  const kind = value.kind;
  const spanIdValue = value.span_id ?? value.spanId ?? null;
  const headOffsetValue = value.head_offset ?? value.headOffset ?? null;
  const styleId = nativeFrameUint64(
    value.style_id ?? value.styleId,
    `native frame cell ${index} style ID`,
    artifactPath,
  );
  if (kind !== "empty" && kind !== "head" && kind !== "continuation") {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native frame cell ${index} has an unsupported kind`,
      artifactPath,
    );
  }
  const spanId =
    spanIdValue === null || spanIdValue === undefined
      ? null
      : nativeFrameUint64(spanIdValue, `native frame cell ${index} span ID`, artifactPath);
  const headOffset =
    headOffsetValue === null || headOffsetValue === undefined
      ? null
      : nativeFramePositiveOffset(
          headOffsetValue,
          `native frame cell ${index} offset`,
          artifactPath,
        );
  const { selectable, selected, rendererSelected } = nativeFrameSelectionMetadata(
    value,
    `native frame cell ${index}`,
    artifactPath,
  );
  if (
    (kind === "empty" && (spanId !== null || headOffset !== null)) ||
    (kind === "head" && (spanId === null || headOffset !== null)) ||
    (kind === "continuation" && (spanId === null || headOffset === null || headOffset < 1)) ||
    (spanId !== null && !spanIds.has(spanId))
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native frame cell ${index} has inconsistent span metadata`,
      artifactPath,
    );
  }
  return Object.freeze({
    kind,
    spanId,
    headOffset,
    styleId,
    selectable,
    selected,
    rendererSelected,
  });
}

function nativeFrameSelectionMetadata(
  value: Readonly<Record<string, unknown>>,
  label: string,
  artifactPath: string,
): NativeFrameSelectionMetadata {
  const selectable = value.selectable ?? false;
  const selected = value.selected ?? false;
  const rendererSelected = value.renderer_selected ?? value.rendererSelected ?? false;
  if (
    typeof selectable !== "boolean" ||
    typeof selected !== "boolean" ||
    typeof rendererSelected !== "boolean" ||
    (rendererSelected && (!selectable || !selected))
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} selection metadata is invalid`,
      artifactPath,
    );
  }
  return Object.freeze({ selectable, selected, rendererSelected });
}

function nativeFrameCursor(
  value: unknown,
  columns: number,
  rows: number,
  artifactPath: string,
): NativeFrameCursor | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame cursor is not an object",
      artifactPath,
    );
  }
  const shape = value.shape;
  if (shape !== "bar" && shape !== "block" && shape !== "underline") {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame cursor shape is invalid",
      artifactPath,
    );
  }
  if (typeof value.visible !== "boolean") {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame cursor visibility is invalid",
      artifactPath,
    );
  }
  return Object.freeze({
    column: nativeFrameCoordinate(
      value.column,
      columns,
      "native frame cursor column",
      artifactPath,
    ),
    row: nativeFrameCoordinate(value.row, rows, "native frame cursor row", artifactPath),
    visible: value.visible,
    shape,
  });
}

function nativeFrameCoordinate(
  value: unknown,
  dimension: number,
  label: string,
  artifactPath: string,
): number {
  if (!isSafeCount(value) || value >= dimension) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the frame viewport`,
      artifactPath,
    );
  }
  return value;
}

function nativeFramePositiveOffset(value: unknown, label: string, artifactPath: string): number {
  if (!isSafeCount(value) || value < 1 || value > MAX_NATIVE_FRAME_DIMENSION) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the native frame limit`,
      artifactPath,
    );
  }
  return value;
}
