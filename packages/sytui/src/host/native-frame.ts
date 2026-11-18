import { NativeLoaderError } from "./native-loader-error.ts";
import { isUnicodeProfileId, type UnicodeProfileId } from "../core/unicode-profile.ts";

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
  /** Canonical Unicode profile that produced all span widths in this frame. */
  readonly unicodeProfile: UnicodeProfileId;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly NativeFrameSpan[];
  readonly cells: readonly NativeFrameCell[];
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

/** Reads the full frame behind a header-only snapshot; `undefined` once native has dropped it. */
export type NativeFrameFetch = (frameHash: string) => unknown;

export function nativeFrameSnapshot(
  value: unknown,
  artifactPath: string,
  fetchFrame?: NativeFrameFetch,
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
  const unicodeProfileValue = value.unicode_profile ?? value.unicodeProfile;
  if (
    value.unicode_profile !== undefined &&
    value.unicodeProfile !== undefined &&
    value.unicode_profile !== value.unicodeProfile
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame Unicode profile aliases disagree",
      artifactPath,
    );
  }
  if (!isUnicodeProfileId(unicodeProfileValue)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame Unicode profile is unsupported or missing",
      artifactPath,
    );
  }
  const unicodeProfile = unicodeProfileValue;
  const columns = nativeFrameDimension(value.columns, "native frame columns", artifactPath);
  const rows = nativeFrameDimension(value.rows, "native frame rows", artifactPath);
  const spansValue = value.spans;
  const runsValue = value.empty_runs ?? value.emptyRuns;
  if (columns * rows > MAX_NATIVE_FRAME_CELLS) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid native frame cell count",
      artifactPath,
    );
  }
  if (spansValue === undefined && runsValue === undefined) {
    if (fetchFrame === undefined) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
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
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned incomplete native frame tables",
      artifactPath,
    );
  }
  if (spansValue.length > MAX_NATIVE_FRAME_SPANS) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned too many native frame spans",
      artifactPath,
    );
  }
  const budget: NativeFrameBudget = { textBytes: 0, textUnits: 0, spanCells: 0 };
  const spanIds = new Set<string>();
  const spans = spansValue.map((entry: unknown, index: number) =>
    nativeFrameSpan(entry, index, columns, rows, spanIds, unicodeProfile, budget, artifactPath),
  );
  const cells = nativeFrameCells(spans, runsValue, columns, rows, artifactPath);
  const cursor = nativeFrameCursor(value.cursor, columns, rows, artifactPath);
  return Object.freeze({
    frameHash,
    unicodeProfile,
    columns,
    rows,
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
    cursor,
  });
}

type NativeFrameTables = Pick<NativeFrameSnapshot, "spans" | "cells">;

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
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "the native frame was replaced before its tables were read",
        artifactPath,
      );
    }
    tables = { spans: full.spans, cells: full.cells };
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
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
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
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame empty run ${runIndex} is not an object`,
        artifactPath,
      );
    }
    const { start, count } = run;
    if (!isSafeCount(start) || !isSafeCount(count) || count < 1 || start + count > cellCount) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame empty run ${runIndex} is outside the frame viewport`,
        artifactPath,
      );
    }
    const empty: NativeFrameCell = Object.freeze({
      kind: "empty",
      spanId: null,
      headOffset: null,
      styleId: nativeFrameUint64(
        run.style_id ?? run.styleId,
        `native frame empty run ${runIndex} style ID`,
        artifactPath,
      ),
      selectable: false,
      selected: false,
      rendererSelected: false,
    });
    for (let index = start; index < start + count; index += 1) {
      if (cells[index] !== undefined) {
        throw new NativeLoaderError(
          "SYTUI_NATIVE_ARTIFACT_INVALID",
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
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        `native frame cell ${index} is missing`,
        artifactPath,
      );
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
  unicodeProfile: UnicodeProfileId,
  budget: NativeFrameBudget,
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
  validateNativeFrameSpanText(text, width, index, unicodeProfile, budget, artifactPath);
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

function validateNativeFrameSpanText(
  text: string,
  width: number,
  index: number,
  unicodeProfile: UnicodeProfileId,
  budget: NativeFrameBudget,
  artifactPath: string,
): void {
  const textUnits = text.length;
  if (textUnits > MAX_NATIVE_FRAME_SPAN_TEXT) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native frame span ${index} text exceeds its bounded text limit`,
      artifactPath,
    );
  }
  const facts = nativeSpanTextFacts(text, unicodeProfile);
  if (facts === null) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `native frame span ${index} text contains malformed UTF-16`,
      artifactPath,
    );
  }
  const textBytes = facts.bytes;
  if (budget.textUnits > MAX_NATIVE_FRAME_TEXT_UNITS - textUnits) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame exceeds its aggregate text-unit limit",
      artifactPath,
    );
  }
  if (budget.textBytes > MAX_NATIVE_FRAME_TEXT_BYTES - textBytes) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame exceeds its aggregate UTF-8 text limit",
      artifactPath,
    );
  }
  if (budget.spanCells > MAX_NATIVE_FRAME_CELLS - width) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native frame exceeds its aggregate span-cell limit",
      artifactPath,
    );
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
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `${label} is outside the native source offset limit`,
      artifactPath,
    );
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

interface NativeSpanTextFacts {
  readonly bytes: number;
}

// Well-formedness and UTF-8 size are pure functions of
// (profile, text), so identical span text from consecutive frames is measured
// once. Only well-formed text is recorded; the budget checks stay per span.
const MAX_SPAN_TEXT_FACT_CODE_UNITS = 262_144;
const spanTextFacts = new Map<UnicodeProfileId, Map<string, NativeSpanTextFacts>>();
let spanTextFactCodeUnits = 0;

function nativeSpanTextFacts(text: string, profile: UnicodeProfileId): NativeSpanTextFacts | null {
  let byText = spanTextFacts.get(profile);
  const known = byText?.get(text);
  if (known !== undefined) return known;
  if (!isWellFormedUtf16(text)) return null;
  // The engine decides how wide a span is. Measuring it again here with the runtime's own
  // grapheme rules disagreed on unusual sequences and turned a valid frame into a fatal error.
  const facts = Object.freeze({ bytes: utf8ByteLength(text) });
  if (spanTextFactCodeUnits + text.length > MAX_SPAN_TEXT_FACT_CODE_UNITS) {
    spanTextFacts.clear();
    spanTextFactCodeUnits = 0;
    byText = undefined;
  }
  if (byText === undefined) {
    byText = new Map<string, NativeSpanTextFacts>();
    spanTextFacts.set(profile, byText);
  }
  byText.set(text, facts);
  spanTextFactCodeUnits += text.length;
  return facts;
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0xd800 || codeUnit > 0xdfff) continue;
    if (codeUnit > 0xdbff) return false;
    const next = value.charCodeAt(index + 1);
    // charCodeAt past the end is NaN, which a negated range test also rejects.
    if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    index += 1;
  }
  return true;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}
