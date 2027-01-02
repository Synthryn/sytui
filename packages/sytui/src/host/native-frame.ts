import { invalidNativeArtifact } from "./native-loader-error.ts";
import { isUnicodeProfileId, type UnicodeProfileId } from "../core/unicode-profile.ts";
import { isRecord, isSafeCount } from "../runtime/guards.ts";
import { utf8ByteLength } from "../runtime/text.ts";

export interface NativeFrameSpan {
  readonly id: string;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  /** Rows the drawn text covers, from `row` down. Default: 1. */
  readonly rows?: number;
  readonly text: string;
  readonly styleId: string;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
  readonly sourceNode: string | null;
  readonly selectable?: boolean;
  readonly selected?: boolean;
  readonly rendererSelected?: boolean;
}

/** A selectable grapheme that something painted later lies over. It has no cells of its own. */
export interface NativeCoveredSpan {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
  readonly sourceNode: string | null;
  /** The node that is painted over it. */
  readonly cover: string | null;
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
  /** Canonical Unicode profile that produced all span widths in this frame. */
  readonly unicodeProfile: UnicodeProfileId;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly NativeFrameSpan[];
  readonly cells: readonly NativeFrameCell[];
  /** Selectable text under something painted later; none when absent. */
  readonly covered?: readonly NativeCoveredSpan[];
  readonly cursor: NativeFrameCursor | null;
}

const MAX_NATIVE_FRAME_DIMENSION = 32_768;
const MAX_NATIVE_FRAME_CELLS = 1_000_000;
const MAX_NATIVE_FRAME_SPAN_TEXT = 1_000_000;
const MAX_NATIVE_FRAME_TEXT_UNITS = MAX_NATIVE_FRAME_SPAN_TEXT;
const MAX_NATIVE_FRAME_TEXT_BYTES = 65_536;
const MAX_NATIVE_FRAME_SPANS = MAX_NATIVE_FRAME_CELLS;
const MAX_NATIVE_FRAME_SOURCE_OFFSET = 65_536;
const MAX_NATIVE_UINT64 = (1n << 64n) - 1n;

interface NativeFrameBudget {
  textBytes: number;
  textUnits: number;
  spanCells: number;
}

function nativeFrameUint64(
  value: unknown,
  label: string,
  artifactPath: string,
  allowZero = true,
): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw invalidNativeArtifact(
      `${label} must be a canonical unsigned 64-bit integer`,
      artifactPath,
    );
  }
  const parsed = BigInt(value);
  if (parsed > MAX_NATIVE_UINT64 || (!allowZero && parsed === 0n)) {
    throw invalidNativeArtifact(`${label} is out of range`, artifactPath);
  }
  return parsed.toString(10);
}

function nativeFrameDimension(value: unknown, label: string, artifactPath: string): number {
  if (!isSafeCount(value) || value < 1 || value > MAX_NATIVE_FRAME_DIMENSION) {
    throw invalidNativeArtifact(
      `${label} is outside the native frame dimension limit`,
      artifactPath,
    );
  }
  return value;
}

/** Reads the full frame behind a header-only snapshot; `undefined` once native has dropped it. */
export type NativeFrameFetch = (frameHash: string) => unknown;

export function nativeFrameSnapshot(
  value: unknown,
  artifactPath: string,
  fetchFrame?: NativeFrameFetch,
): NativeFrameSnapshot | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw invalidNativeArtifact(
      "the artifact returned an invalid native frame snapshot",
      artifactPath,
    );
  }
  const frameHash = nativeFrameUint64(value.frameHash, "native frame hash", artifactPath);
  const unicodeProfile = value.unicodeProfile;
  if (!isUnicodeProfileId(unicodeProfile)) {
    throw invalidNativeArtifact(
      "native frame Unicode profile is unsupported or missing",
      artifactPath,
    );
  }
  const columns = nativeFrameDimension(value.columns, "native frame columns", artifactPath);
  const rows = nativeFrameDimension(value.rows, "native frame rows", artifactPath);
  const spansValue = value.spans;
  const runsValue = value.emptyRuns;
  if (columns * rows > MAX_NATIVE_FRAME_CELLS) {
    throw invalidNativeArtifact(
      "the artifact returned an invalid native frame cell count",
      artifactPath,
    );
  }
  if (spansValue === undefined && runsValue === undefined) {
    if (fetchFrame === undefined) {
      throw invalidNativeArtifact(
        "the artifact returned incomplete native frame tables",
        artifactPath,
      );
    }
    return lazyNativeFrame(
      { frameHash, unicodeProfile, columns, rows },
      nativeFrameCursor(value.cursor, columns, rows, artifactPath),
      fetchFrame,
      artifactPath,
    );
  }
  if (!Array.isArray(spansValue) || !Array.isArray(runsValue)) {
    throw invalidNativeArtifact(
      "the artifact returned incomplete native frame tables",
      artifactPath,
    );
  }
  if (spansValue.length > MAX_NATIVE_FRAME_SPANS) {
    throw invalidNativeArtifact("the artifact returned too many native frame spans", artifactPath);
  }
  const budget: NativeFrameBudget = { textBytes: 0, textUnits: 0, spanCells: 0 };
  const spanIds = new Set<string>();
  const spans = spansValue.map((entry: unknown, index: number) =>
    nativeFrameSpan(entry, index, columns, rows, spanIds, budget, artifactPath),
  );
  const cells = nativeFrameCells(spans, runsValue, columns, rows, artifactPath);
  const covered = nativeCoveredSpans(value.covered, columns, rows, artifactPath);
  const cursor = nativeFrameCursor(value.cursor, columns, rows, artifactPath);
  return Object.freeze({
    frameHash,
    unicodeProfile,
    columns,
    rows,
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
    ...(covered.length === 0 ? {} : { covered }),
    cursor,
  });
}

type NativeFrameTables = Required<Pick<NativeFrameSnapshot, "spans" | "cells" | "covered">>;

/** How to read the tables of each header-only frame; `null` once native has dropped them. */
const lazyFrameTables = new WeakMap<NativeFrameSnapshot, () => NativeFrameTables | null>();

/** Thrown by `spans` and `cells` of a header-only frame whose tables native has dropped. */
export class NativeFrameEvictedError extends Error {
  constructor(frameHash: string) {
    super(`native dropped frame ${frameHash} before its tables were read`);
    this.name = "NativeFrameEvictedError";
  }
}

/**
 * `frame` while its tables can be read, else `null`. Native keeps only its newest frames, so a
 * consumer that reads a frame later than the commit that delivered it asks here first and goes
 * without a frame that is gone, instead of meeting `NativeFrameEvictedError` in a read.
 */
export function retainedNativeFrame(frame: NativeFrameSnapshot | null): NativeFrameSnapshot | null {
  if (frame === null) return null;
  const load = lazyFrameTables.get(frame);
  return load === undefined || load() !== null ? frame : null;
}

/**
 * Native delivers only the frame header with each commit. The span and cell tables are read and
 * validated the first time a consumer touches them, so a commit nobody inspects pays nothing.
 */
function lazyNativeFrame(
  header: Pick<NativeFrameSnapshot, "frameHash" | "unicodeProfile" | "columns" | "rows">,
  cursor: NativeFrameCursor | null,
  fetchFrame: NativeFrameFetch,
  artifactPath: string,
): NativeFrameSnapshot {
  let tables: NativeFrameTables | null | undefined;
  const load = (): NativeFrameTables | null => {
    if (tables !== undefined) return tables;
    const full = nativeFrameSnapshot(fetchFrame(header.frameHash), artifactPath);
    if (full === null) {
      // Native never brings a dropped frame back, so it is asked once.
      tables = null;
      return tables;
    }
    if (
      full.frameHash !== header.frameHash ||
      full.columns !== header.columns ||
      full.rows !== header.rows
    ) {
      throw invalidNativeArtifact(
        "the native frame was replaced before its tables were read",
        artifactPath,
      );
    }
    tables = { spans: full.spans, cells: full.cells, covered: full.covered ?? [] };
    return tables;
  };
  const read = (): NativeFrameTables => {
    const loaded = load();
    if (loaded === null) throw new NativeFrameEvictedError(header.frameHash);
    return loaded;
  };
  const frame = Object.freeze({
    ...header,
    cursor,
    get spans() {
      return read().spans;
    },
    get cells() {
      return read().cells;
    },
    get covered() {
      return read().covered;
    },
  });
  lazyFrameTables.set(frame, load);
  return frame;
}

interface NativeFrameSelectionMetadata {
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly rendererSelected: boolean;
}

/**
 * Build the complete cell table from the span table and the empty-cell style runs, so the two
 * cannot disagree. Every cell must be covered exactly once.
 */
function nativeFrameCells(
  spans: readonly NativeFrameSpan[],
  runs: readonly unknown[],
  columns: number,
  rows: number,
  artifactPath: string,
): readonly NativeFrameCell[] {
  const cellCount = columns * rows;
  const cells = Array.from<NativeFrameCell | undefined>({ length: cellCount });
  for (const span of spans) {
    for (let offset = 0; offset < span.width; offset += 1) {
      const index = span.row * columns + span.column + offset;
      if (cells[index] !== undefined) {
        throw invalidNativeArtifact(
          `native frame span ${span.id} overlaps another span`,
          artifactPath,
        );
      }
      cells[index] = Object.freeze({
        kind: offset === 0 ? "head" : "continuation",
        spanId: span.id,
        headOffset: offset === 0 ? null : offset,
        styleId: span.styleId,
        selectable: span.selectable === true,
        selected: span.selected === true,
        rendererSelected: span.rendererSelected === true,
      });
    }
  }
  runs.forEach((run: unknown, runIndex: number) => {
    if (!isRecord(run)) {
      throw invalidNativeArtifact(
        `native frame empty run ${runIndex} is not an object`,
        artifactPath,
      );
    }
    const { start, count } = run;
    if (!isSafeCount(start) || !isSafeCount(count) || count < 1 || start + count > cellCount) {
      throw invalidNativeArtifact(
        `native frame empty run ${runIndex} is outside the frame viewport`,
        artifactPath,
      );
    }
    const empty: NativeFrameCell = Object.freeze({
      kind: "empty",
      spanId: null,
      headOffset: null,
      styleId: nativeFrameUint64(
        run.styleId,
        `native frame empty run ${runIndex} style ID`,
        artifactPath,
      ),
      selectable: false,
      selected: false,
      rendererSelected: false,
    });
    for (let index = start; index < start + count; index += 1) {
      if (cells[index] !== undefined) {
        throw invalidNativeArtifact(
          `native frame cell ${index} claims a used span position`,
          artifactPath,
        );
      }
      cells[index] = empty;
    }
  });
  const complete: NativeFrameCell[] = [];
  for (let index = 0; index < cellCount; index += 1) {
    const cell = cells[index];
    if (cell === undefined) {
      throw invalidNativeArtifact(`native frame cell ${index} is missing`, artifactPath);
    }
    complete.push(cell);
  }
  return Object.freeze(complete);
}

function nativeFrameSpan(
  value: unknown,
  index: number,
  columns: number,
  rows: number,
  spanIds: Set<string>,
  budget: NativeFrameBudget,
  artifactPath: string,
): NativeFrameSpan {
  if (!isRecord(value)) {
    throw invalidNativeArtifact(`native frame span ${index} is not an object`, artifactPath);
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
  const spanRows = value.rows ?? 1;
  const text = value.text;
  const styleId = nativeFrameUint64(
    value.styleId ?? "0",
    `native frame span ${index} style ID`,
    artifactPath,
  );
  const sourceStart = nativeFrameNullableOffset(
    value.sourceStart ?? null,
    `native frame span ${index} source start`,
    artifactPath,
  );
  const sourceEnd = nativeFrameNullableOffset(
    value.sourceEnd ?? null,
    `native frame span ${index} source end`,
    artifactPath,
  );
  const sourceNodeValue = value.sourceNode ?? null;
  const sourceNode =
    sourceNodeValue === null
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
    !isSafeCount(spanRows) ||
    spanRows < 1 ||
    typeof text !== "string" ||
    text.length < 1 ||
    text.length > MAX_NATIVE_FRAME_SPAN_TEXT ||
    spanIds.has(id) ||
    (sourceStart === null) !== (sourceEnd === null) ||
    (sourceStart !== null && sourceEnd !== null && sourceEnd <= sourceStart)
  ) {
    throw invalidNativeArtifact(
      `native frame span ${index} has invalid bounded text or identity`,
      artifactPath,
    );
  }
  validateNativeFrameSpanText(text, width, index, budget, artifactPath);
  spanIds.add(id);
  return Object.freeze({
    id,
    row,
    column,
    width,
    rows: spanRows,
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

function nativeCoveredSpans(
  value: unknown,
  columns: number,
  rows: number,
  artifactPath: string,
): readonly NativeCoveredSpan[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_NATIVE_FRAME_SPANS) {
    throw invalidNativeArtifact("native covered spans are not a bounded list", artifactPath);
  }
  const budget: NativeFrameBudget = { textBytes: 0, textUnits: 0, spanCells: 0 };
  const ids = new Set<string>();
  const spans = value.map((entry: unknown, index: number): NativeCoveredSpan => {
    if (!isRecord(entry)) {
      throw invalidNativeArtifact(`native covered span ${index} is not an object`, artifactPath);
    }
    const { row, column, width, text, sourceStart, sourceEnd, sourceNode } = nativeFrameSpan(
      { ...entry, id: String(index) },
      index,
      columns,
      rows,
      ids,
      budget,
      artifactPath,
    );
    const cover =
      entry.cover === undefined || entry.cover === null
        ? null
        : nativeFrameUint64(entry.cover, `native covered span ${index} cover`, artifactPath, false);
    return Object.freeze({
      row,
      column,
      width,
      text,
      sourceStart,
      sourceEnd,
      sourceNode,
      cover,
    });
  });
  return Object.freeze(spans);
}

function validateNativeFrameSpanText(
  text: string,
  width: number,
  index: number,
  budget: NativeFrameBudget,
  artifactPath: string,
): void {
  const textUnits = text.length;
  const textBytes = spanTextUtf8Bytes(text);
  if (textBytes === null) {
    throw invalidNativeArtifact(
      `native frame span ${index} text contains malformed UTF-16`,
      artifactPath,
    );
  }
  if (budget.textUnits > MAX_NATIVE_FRAME_TEXT_UNITS - textUnits) {
    throw invalidNativeArtifact("native frame exceeds its aggregate text-unit limit", artifactPath);
  }
  if (budget.textBytes > MAX_NATIVE_FRAME_TEXT_BYTES - textBytes) {
    throw invalidNativeArtifact(
      "native frame exceeds its aggregate UTF-8 text limit",
      artifactPath,
    );
  }
  if (budget.spanCells > MAX_NATIVE_FRAME_CELLS - width) {
    throw invalidNativeArtifact("native frame exceeds its aggregate span-cell limit", artifactPath);
  }
  budget.textUnits += textUnits;
  budget.textBytes += textBytes;
  budget.spanCells += width;
}

function nativeFrameNullableOffset(
  value: unknown,
  label: string,
  artifactPath: string,
): number | null {
  if (value === null || value === undefined) return null;
  if (!isSafeCount(value) || value > MAX_NATIVE_FRAME_SOURCE_OFFSET) {
    throw invalidNativeArtifact(`${label} is outside the native source offset limit`, artifactPath);
  }
  return value;
}

function nativeFrameSelectionMetadata(
  value: Readonly<Record<string, unknown>>,
  label: string,
  artifactPath: string,
): NativeFrameSelectionMetadata {
  const selectable = value.selectable ?? false;
  const selected = value.selected ?? false;
  const rendererSelected = value.rendererSelected ?? false;
  if (
    typeof selectable !== "boolean" ||
    typeof selected !== "boolean" ||
    typeof rendererSelected !== "boolean" ||
    (rendererSelected && (!selectable || !selected))
  ) {
    throw invalidNativeArtifact(`${label} selection metadata is invalid`, artifactPath);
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
    throw invalidNativeArtifact("native frame cursor is not an object", artifactPath);
  }
  const shape = value.shape;
  if (shape !== "bar" && shape !== "block" && shape !== "underline") {
    throw invalidNativeArtifact("native frame cursor shape is invalid", artifactPath);
  }
  if (typeof value.visible !== "boolean") {
    throw invalidNativeArtifact("native frame cursor visibility is invalid", artifactPath);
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
    throw invalidNativeArtifact(`${label} is outside the frame viewport`, artifactPath);
  }
  return value;
}

// Identical span text recurs across frames, so it is measured once.
const MAX_SPAN_TEXT_MEMO_CODE_UNITS = 262_144;
const spanTextBytes = new Map<string, number>();
let spanTextMemoCodeUnits = 0;

/** The UTF-8 size of `text`, or null when it is not well-formed UTF-16. */
function spanTextUtf8Bytes(text: string): number | null {
  const known = spanTextBytes.get(text);
  if (known !== undefined) return known;
  if (!text.isWellFormed()) return null;
  // The engine alone decides how wide a span is: the runtime's grapheme rules disagree on unusual
  // sequences and would reject a valid frame.
  const bytes = utf8ByteLength(text);
  if (spanTextMemoCodeUnits + text.length > MAX_SPAN_TEXT_MEMO_CODE_UNITS) {
    spanTextBytes.clear();
    spanTextMemoCodeUnits = 0;
  }
  spanTextBytes.set(text, bytes);
  spanTextMemoCodeUnits += text.length;
  return bytes;
}
