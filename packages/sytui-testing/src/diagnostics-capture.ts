import { sha256Text, type CellFrame } from "@sytui/spec";
import { createSyntheticCaptureProvenance } from "./capture-provenance.ts";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { diagnosticContext } from "./diagnostics-shared.ts";
import { redactText } from "./privacy.ts";
import { frameSpanIsVisible } from "./component-renderer-screen.ts";
import {
  boundedCaptureString,
  compareCaptureSpans,
  compareRanges,
  createCaptureBudget,
  spendCaptureWork,
  stableCaptureSort,
  type CaptureBudget,
  type CaptureSpan,
  type CaptureStyle,
} from "./diagnostic-capture-bounds.ts";
import type { ScenarioRunnerResult } from "./types.ts";
import type { VisualInspectorColorDepth, VisualPngCapture } from "./diagnostics-visual-types.ts";

const MAX_CAPTURE_COLUMNS = 512;
const MAX_CAPTURE_ROWS = 512;
const MAX_CAPTURE_SPANS = 16_384;
const MAX_CAPTURE_CHARACTERS = 1_000_000;
const MAX_CAPTURE_ANSI_BYTES = 4 * 1024 * 1024;
const MAX_CAPTURE_METADATA_CHARACTERS = 64;
const REDACTED_TEXT = new TextEncoder().encode("<redacted>");
const MAX_PNG_PIXELS = 1_000_000;
const MAX_PNG_DIMENSION = 2_048;
const DEFAULT_CELL_WIDTH = 8;
const DEFAULT_CELL_HEIGHT = 16;
const ANSI16_CODES: Readonly<Record<string, number>> = Object.freeze({
  black: 0,
  blue: 4,
  cyan: 6,
  green: 2,
  magenta: 5,
  red: 1,
  white: 7,
  yellow: 3,
  "bright-black": 60,
  "bright-blue": 64,
  "bright-cyan": 66,
  "bright-green": 62,
  "bright-magenta": 65,
  "bright-red": 61,
  "bright-white": 67,
  "bright-yellow": 63,
});
const ANSI16_RGB: readonly (readonly [number, number, number])[] = Object.freeze([
  [0, 0, 0],
  [128, 0, 0],
  [0, 128, 0],
  [128, 128, 0],
  [0, 0, 128],
  [128, 0, 128],
  [0, 128, 128],
  [192, 192, 192],
  [128, 128, 128],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [0, 0, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
]);
const DEFAULT_BACKGROUND: readonly [number, number, number] = [0, 0, 0];
const DEFAULT_FOREGROUND: readonly [number, number, number] = [220, 220, 220];

export interface DiagnosticFrameCaptureOptions {
  readonly redactedNodeIds?: ReadonlySet<string>;
  readonly redactSensitive?: boolean;
  readonly colorDepth?: VisualInspectorColorDepth;
  readonly noColor?: boolean;
  readonly cellWidth?: number;
  readonly cellHeight?: number;
}

/** Native output evidence used for an ANSI diagnostic capture. */
export interface DiagnosticNativeAnsiEvidence {
  readonly output: Uint8Array;
  /** UTF-8 byte ranges emitted by native for sensitive display spans. */
  readonly redactedRanges?: readonly DiagnosticNativeAnsiRange[];
}

/** One UTF-8 byte range in native ANSI output that must be redacted. */
export interface DiagnosticNativeAnsiRange {
  readonly start: number;
  readonly end: number;
}

interface CaptureDimensions {
  readonly columns: number;
  readonly rows: number;
}

interface CaptureLine {
  readonly segments: string[];
  column: number;
}

interface PixelColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

/** Capture a bounded plain-text projection without terminal controls. */
export function captureDiagnosticText(
  frame: CellFrame,
  options: DiagnosticFrameCaptureOptions = {},
): string {
  try {
    return captureTextInternal(frame, options);
  } catch {
    return "capture unavailable";
  }
}

/** Capture bounded UTF-8 output produced by the native renderer. */
export function captureDiagnosticAnsi(
  evidence: Uint8Array | DiagnosticNativeAnsiEvidence,
  options: DiagnosticFrameCaptureOptions = {},
): string {
  try {
    // Native output already carries the negotiated terminal profile; these
    // options remain accepted so callers can share one capture configuration.
    void options;
    const budget = createCaptureBudget();
    const native = nativeAnsiEvidence(evidence, budget);
    const bytes = redactNativeAnsi(native.output, native.redactedRanges, budget);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.length > MAX_CAPTURE_CHARACTERS ? "capture unavailable" : text;
  } catch {
    return "capture unavailable";
  }
}

/** Encode a bounded deterministic PNG preview; pixels never carry terminal bytes. */
export function captureDiagnosticPng(
  frame: CellFrame,
  options: DiagnosticFrameCaptureOptions = {},
): ScenarioRunnerResult<VisualPngCapture> {
  try {
    const capture = encodePng(frame, options);
    return scenarioSuccess(capture);
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_DIAGNOSTIC_INVALID",
      "invalid-input",
      ["a complete bounded CellFrame"],
      ["PNG capture input is malformed or exceeds its bounded raster"],
      "capture a current frame within the visual inspector limits",
      null,
      diagnosticContext("diagnostics.inspect", cause),
    );
  }
}

function captureTextInternal(frame: CellFrame, options: DiagnosticFrameCaptureOptions): string {
  const budget = createCaptureBudget();
  const dimensions = captureDimensions(frame);
  spendCaptureWork(budget, dimensions.rows);
  const lines: CaptureLine[] = Array.from({ length: dimensions.rows }, () => ({
    column: 0,
    segments: [],
  }));
  let characters = 0;
  for (const span of captureSpans(frame, budget)) {
    const line = lines[span.row];
    if (line === undefined) continue;
    const startColumn = Math.max(0, Math.min(dimensions.columns, span.startColumn));
    const width = Math.max(0, Math.min(dimensions.columns - startColumn, span.width));
    if (width === 0) continue;
    const text = captureSpanText(span, options);
    const gap = Math.max(0, startColumn - line.column);
    const addition = gap + text.length;
    if (addition > MAX_CAPTURE_CHARACTERS - characters) {
      throw new RangeError("diagnostic capture output is outside its bounded range");
    }
    spendCaptureWork(budget, addition);
    if (gap > 0) line.segments.push(spaces(gap));
    line.segments.push(text);
    line.column = Math.max(line.column, startColumn + width);
    characters += addition;
  }
  const result = trimCaptureLines(lines.map((line) => line.segments.join("")));
  if (result.length > MAX_CAPTURE_CHARACTERS) {
    throw new RangeError("diagnostic capture output is outside its bounded range");
  }
  return result;
}

function nativeAnsiEvidence(
  evidence: Uint8Array | DiagnosticNativeAnsiEvidence,
  budget: CaptureBudget,
): DiagnosticNativeAnsiEvidence {
  let sourceOutput: Uint8Array;
  let redactedRanges: readonly DiagnosticNativeAnsiRange[] | undefined;
  if (isNativeAnsiOutput(evidence)) {
    sourceOutput = evidence;
  } else {
    const candidateOutput: unknown = evidence?.output;
    if (evidence === null || typeof evidence !== "object" || !isNativeAnsiOutput(candidateOutput)) {
      throw new TypeError("native ANSI evidence is malformed");
    }
    sourceOutput = candidateOutput;
  }
  const outputLength = sourceOutput.byteLength;
  if (!isSafeInteger(outputLength) || outputLength < 0 || outputLength > MAX_CAPTURE_ANSI_BYTES) {
    throw new RangeError("native ANSI output is outside its bounded range");
  }
  const output = new Uint8Array(sourceOutput);
  if (!isNativeAnsiOutput(evidence)) {
    const candidateRanges: unknown = evidence.redactedRanges;
    if (candidateRanges !== undefined) {
      if (!isReadonlyArray(candidateRanges)) {
        throw new RangeError("native ANSI redaction evidence is outside its bounded range");
      }
      const rangeCount = candidateRanges.length;
      if (!isSafeInteger(rangeCount) || rangeCount < 0 || rangeCount > MAX_CAPTURE_SPANS) {
        throw new RangeError("native ANSI redaction evidence is outside its bounded range");
      }
      const normalizedRanges: DiagnosticNativeAnsiRange[] = [];
      for (let index = 0; index < rangeCount; index += 1) {
        spendCaptureWork(budget);
        const value = candidateRanges[index];
        if (!isRecord(value)) {
          throw new TypeError("native ANSI redaction evidence is malformed");
        }
        const start = value.start;
        const end = value.end;
        if (
          !isSafeInteger(start) ||
          !isSafeInteger(end) ||
          start < 0 ||
          start >= end ||
          end > outputLength
        ) {
          throw new TypeError("native ANSI redaction evidence is malformed");
        }
        normalizedRanges.push(Object.freeze({ start, end }));
      }
      redactedRanges = Object.freeze(normalizedRanges);
    }
  }
  if (redactedRanges === undefined) return Object.freeze({ output });
  return Object.freeze({
    output,
    redactedRanges,
  });
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isNativeAnsiOutput(value: unknown): value is Uint8Array {
  try {
    return (
      value instanceof Uint8Array &&
      Object.getPrototypeOf(value) === Uint8Array.prototype &&
      Object.getOwnPropertyDescriptor(value, "byteLength") === undefined
    );
  } catch {
    return false;
  }
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function unknownValue(value: unknown): unknown {
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function redactNativeAnsi(
  output: Uint8Array,
  redactedRanges: readonly DiagnosticNativeAnsiRange[] | undefined,
  budget: CaptureBudget,
): Uint8Array {
  if (redactedRanges === undefined || redactedRanges.length === 0) {
    return output;
  }
  const ranges = stableCaptureSort(redactedRanges, compareRanges, budget);
  const merged: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    spendCaptureWork(budget);
    const previous = merged.at(-1);
    if (previous !== undefined && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  let removedLength = 0;
  for (const range of merged) {
    spendCaptureWork(budget);
    removedLength += range.end - range.start;
  }
  const replacementLength =
    output.byteLength + merged.length * REDACTED_TEXT.byteLength - removedLength;
  if (replacementLength > MAX_CAPTURE_ANSI_BYTES) {
    throw new RangeError("native ANSI redaction output is outside its bounded range");
  }
  const bytes = new Uint8Array(replacementLength);
  let offset = 0;
  let destination = 0;
  for (const range of merged) {
    spendCaptureWork(budget);
    const unchanged = output.subarray(offset, range.start);
    bytes.set(unchanged, destination);
    destination += unchanged.byteLength;
    bytes.set(REDACTED_TEXT, destination);
    destination += REDACTED_TEXT.byteLength;
    offset = range.end;
  }
  bytes.set(output.subarray(offset), destination);
  return bytes;
}

function captureDimensions(frame: CellFrame): CaptureDimensions {
  const columns = boundedDimension(frame.columns, MAX_CAPTURE_COLUMNS);
  const rows = boundedDimension(frame.rows, MAX_CAPTURE_ROWS);
  if (columns < 1 || rows < 1) throw new RangeError("frame dimensions are empty");
  return { columns, rows };
}

function captureSpans(frame: CellFrame, budget: CaptureBudget): readonly CaptureSpan[] {
  const spans: CaptureSpan[] = [];
  const sourceSpans = frame.spans;
  if (!Array.isArray(sourceSpans) || !isSafeInteger(sourceSpans.length) || sourceSpans.length < 0) {
    throw new TypeError("frame spans are malformed");
  }
  const limit = Math.min(sourceSpans.length, MAX_CAPTURE_SPANS);
  for (let index = 0; index < limit; index += 1) {
    spendCaptureWork(budget);
    const span = unknownValue(sourceSpans[index]);
    if (!isRecord(span)) continue;
    const id = boundedCaptureString(span.id, MAX_CAPTURE_METADATA_CHARACTERS, budget);
    const text = boundedCaptureString(span.text, MAX_CAPTURE_CHARACTERS, budget);
    const semanticOwner = boundedCaptureString(
      span.semanticOwner,
      MAX_CAPTURE_METADATA_CHARACTERS,
      budget,
    );
    if (id === null || text === null || semanticOwner === null) continue;
    const row = span.row;
    const startColumn = span.startColumn;
    const width = span.width;
    if (!isSafeInteger(row) || !isSafeInteger(startColumn)) continue;
    if (!isSafeInteger(width) || width < 1) continue;
    const styleIdValue = span.styleId;
    const styleId =
      styleIdValue === undefined
        ? "0"
        : boundedCaptureString(styleIdValue, MAX_CAPTURE_METADATA_CHARACTERS, budget);
    if (styleId === null) continue;
    if (!frameSpanIsVisible(frame, id)) continue;
    spans.push({
      id,
      order: index,
      row,
      startColumn,
      styleId,
      text,
      width,
      semanticOwner,
    });
  }
  return stableCaptureSort(spans, compareCaptureSpans, budget);
}

function captureSpanText(span: CaptureSpan, options: DiagnosticFrameCaptureOptions): string {
  const redacted = options.redactedNodeIds?.has(span.semanticOwner) === true;
  if (redacted) return "<redacted>";
  return redactText(span.text, "full").slice(0, MAX_CAPTURE_CHARACTERS);
}

function trimCaptureLines(lines: readonly string[]): string {
  return lines
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    .replace(/\n+$/u, "");
}

function spaces(count: number): string {
  return count <= 0 ? "" : " ".repeat(Math.min(count, MAX_CAPTURE_COLUMNS));
}

function styleMap(frame: CellFrame, budget: CaptureBudget): ReadonlyMap<string, CaptureStyle> {
  const styles = new Map<string, CaptureStyle>();
  const sourceStyles = frame.styles;
  if (
    !Array.isArray(sourceStyles) ||
    !isSafeInteger(sourceStyles.length) ||
    sourceStyles.length < 0
  ) {
    throw new TypeError("frame styles are malformed");
  }
  const limit = Math.min(sourceStyles.length, MAX_CAPTURE_SPANS);
  for (let index = 0; index < limit; index += 1) {
    spendCaptureWork(budget);
    const style = unknownValue(sourceStyles[index]);
    if (!isRecord(style)) continue;
    const id = boundedCaptureString(style.id, MAX_CAPTURE_METADATA_CHARACTERS, budget);
    if (id === null) continue;
    const foreground = boundedCaptureString(
      style.foreground,
      MAX_CAPTURE_METADATA_CHARACTERS,
      budget,
    );
    const background = boundedCaptureString(
      style.background,
      MAX_CAPTURE_METADATA_CHARACTERS,
      budget,
    );
    styles.set(id, {
      ...(foreground === null ? {} : { foreground }),
      ...(background === null ? {} : { background }),
      id,
    });
  }
  return styles;
}

type ParsedColor =
  | Readonly<{ readonly kind: "default" }>
  | Readonly<{ readonly kind: "ansi16"; readonly code: number }>
  | Readonly<{ readonly kind: "ansi256"; readonly index: number }>
  | Readonly<{
      readonly kind: "truecolor";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
    }>;

function parseColor(value: string): ParsedColor | null {
  if (value === "default") return { kind: "default" };
  const ansi16 =
    value.startsWith("ansi16:") || value.startsWith("ansi16-") ? value.slice(7) : value;
  const ansi16Code = ANSI16_CODES[ansi16];
  if (ansi16Code !== undefined) return { kind: "ansi16", code: ansi16Code };
  const ansi256 =
    value.startsWith("ansi256:") || value.startsWith("ansi256-") ? value.slice(8) : null;
  if (ansi256 !== null && /^[0-9]{1,3}$/u.test(ansi256)) {
    const index = Number(ansi256);
    if (index <= 255) return { kind: "ansi256", index };
  }
  const truecolor = value.startsWith("truecolor:")
    ? value.slice(10)
    : value.startsWith("truecolor-")
      ? value.slice(10)
      : value.startsWith("rgb:")
        ? value.slice(4)
        : value.startsWith("rgb-")
          ? value.slice(4)
          : null;
  if (truecolor !== null && /^[0-9a-f]{6}$/iu.test(truecolor)) {
    return {
      kind: "truecolor",
      red: Number.parseInt(truecolor.slice(0, 2), 16),
      green: Number.parseInt(truecolor.slice(2, 4), 16),
      blue: Number.parseInt(truecolor.slice(4, 6), 16),
    };
  }
  return null;
}

function ansi256Rgb(index: number): PixelColor {
  if (index < 16) {
    const color = ANSI16_RGB[index] ?? ANSI16_RGB[0];
    return { red: color[0], green: color[1], blue: color[2] };
  }
  if (index >= 232) {
    const value = 8 + (index - 232) * 10;
    return { red: value, green: value, blue: value };
  }
  const cube = index - 16;
  const red = Math.floor(cube / 36);
  const green = Math.floor((cube % 36) / 6);
  const blue = cube % 6;
  return {
    red: ansi256Level(red),
    green: ansi256Level(green),
    blue: ansi256Level(blue),
  };
}

function ansi256Level(value: number): number {
  return value === 0 ? 0 : 55 + value * 40;
}

function encodePng(frame: CellFrame, options: DiagnosticFrameCaptureOptions): VisualPngCapture {
  const budget = createCaptureBudget();
  const dimensions = captureDimensions(frame);
  const requestedCellWidth = checkedCellSize(options.cellWidth ?? DEFAULT_CELL_WIDTH);
  const requestedCellHeight = checkedCellSize(options.cellHeight ?? DEFAULT_CELL_HEIGHT);
  const requestedWidth = dimensions.columns * requestedCellWidth;
  const requestedHeight = dimensions.rows * requestedCellHeight;
  const width = Math.max(1, Math.min(MAX_PNG_DIMENSION, requestedWidth));
  const height = Math.max(1, Math.min(MAX_PNG_DIMENSION, requestedHeight));
  const truncated =
    width * height > MAX_PNG_PIXELS || requestedWidth !== width || requestedHeight !== height;
  const boundedWidth = Math.min(width, Math.max(1, Math.floor(MAX_PNG_PIXELS / height)));
  const pixels = new Uint8Array(boundedWidth * height * 4);
  fillPixels(pixels, boundedWidth, height, DEFAULT_BACKGROUND);
  paintSpans(
    frame,
    options,
    pixels,
    boundedWidth,
    height,
    requestedCellWidth,
    requestedCellHeight,
    budget,
  );
  const bytes = pngBytes(pixels, boundedWidth, height);
  const base64 = Buffer.from(bytes).toString("base64");
  return Object.freeze({
    artifactHash: sha256Text(base64),
    base64,
    height,
    kind: "png",
    mimeType: "image/png",
    provenance: createSyntheticCaptureProvenance(base64, requestedCellWidth, requestedCellHeight),
    redacted: true,
    renderRoute: "synthetic",
    schema: "sytui.visual-capture:0.1",
    truncated: truncated || boundedWidth !== width,
    width: boundedWidth,
  });
}

function checkedCellSize(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 32) {
    throw new RangeError("PNG cell size is outside its bounded range");
  }
  return value;
}

function fillPixels(
  pixels: Uint8Array,
  width: number,
  height: number,
  color: readonly [number, number, number],
): void {
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) setPixel(pixels, width, column, row, color);
  }
}

function paintSpans(
  frame: CellFrame,
  options: DiagnosticFrameCaptureOptions,
  pixels: Uint8Array,
  pixelWidth: number,
  pixelHeight: number,
  cellWidth: number,
  cellHeight: number,
  budget: CaptureBudget,
): void {
  const dimensions = captureDimensions(frame);
  const styles = styleMap(frame, budget);
  for (const span of captureSpans(frame, budget)) {
    if (span.row < 0 || span.row >= dimensions.rows || span.startColumn >= dimensions.columns)
      continue;
    const style = styles.get(span.styleId);
    const background = colorFor(style?.background, DEFAULT_BACKGROUND);
    const foreground = colorFor(style?.foreground, DEFAULT_FOREGROUND);
    const startColumn = Math.max(0, span.startColumn);
    const endColumn = Math.min(dimensions.columns, startColumn + span.width);
    const cellCount = endColumn - startColumn;
    spendCaptureWork(budget, cellCount * cellWidth * cellHeight);
    for (let cell = startColumn; cell < endColumn; cell += 1) {
      const x = cell * cellWidth;
      const y = span.row * cellHeight;
      fillCell(pixels, pixelWidth, pixelHeight, x, y, cellWidth, cellHeight, background);
    }
    const redacted = options.redactedNodeIds?.has(span.semanticOwner) === true;
    const text = redacted ? "<redacted>" : redactText(span.text, "full");
    spendCaptureWork(budget, Math.min(text.length, cellCount) * cellWidth * cellHeight);
    let cellOffset = 0;
    for (const character of text) {
      if (cellOffset >= endColumn - startColumn) break;
      if (!isWhitespace(character)) {
        const x = (startColumn + cellOffset) * cellWidth;
        const y = span.row * cellHeight;
        fillGlyph(pixels, pixelWidth, pixelHeight, x, y, cellWidth, cellHeight, foreground);
      }
      cellOffset += 1;
    }
  }
}

function colorFor(
  value: string | undefined,
  fallback: readonly [number, number, number],
): PixelColor {
  if (value === undefined) return { red: fallback[0], green: fallback[1], blue: fallback[2] };
  const parsed = parseColor(value);
  if (parsed === null || parsed.kind === "default") {
    return { red: fallback[0], green: fallback[1], blue: fallback[2] };
  }
  if (parsed.kind === "ansi16") return ansi256Rgb(parsed.code % 60);
  if (parsed.kind === "ansi256") return ansi256Rgb(parsed.index);
  return { red: parsed.red, green: parsed.green, blue: parsed.blue };
}

function fillCell(
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  cellWidth: number,
  cellHeight: number,
  color: PixelColor,
): void {
  const endX = Math.min(width, x + cellWidth);
  const endY = Math.min(height, y + cellHeight);
  for (let row = Math.max(0, y); row < endY; row += 1) {
    for (let column = Math.max(0, x); column < endX; column += 1) {
      setPixel(pixels, width, column, row, [color.red, color.green, color.blue]);
    }
  }
}

function fillGlyph(
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  cellWidth: number,
  cellHeight: number,
  color: PixelColor,
): void {
  const insetX = cellWidth > 2 ? 1 : 0;
  const insetY = cellHeight > 2 ? 2 : 0;
  const glyphWidth = Math.max(1, cellWidth - insetX * 2);
  const glyphHeight = Math.max(1, cellHeight - insetY * 2);
  fillCell(pixels, width, height, x + insetX, y + insetY, glyphWidth, glyphHeight, color);
}

function setPixel(
  pixels: Uint8Array,
  width: number,
  column: number,
  row: number,
  color: readonly [number, number, number],
): void {
  const offset = (row * width + column) * 4;
  pixels[offset] = color[0];
  pixels[offset + 1] = color[1];
  pixels[offset + 2] = color[2];
  pixels[offset + 3] = 255;
}

function pngBytes(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let row = 0; row < height; row += 1) {
    const destination = row * (width * 4 + 1);
    raw[destination] = 0;
    raw.set(pixels.subarray(row * width * 4, (row + 1) * width * 4), destination + 1);
  }
  const compressed = zlibStore(raw);
  return concatBytes(
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", concatBytes(uint32Bytes(width, height), Uint8Array.from([8, 6, 0, 0, 0]))),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array()),
  );
}

function zlibStore(data: Uint8Array): Uint8Array {
  const blocks: number[] = [0x78, 0x01];
  let offset = 0;
  while (offset < data.length || offset === 0) {
    const length = Math.min(65_535, data.length - offset);
    const final = offset + length >= data.length;
    blocks.push(final ? 1 : 0, length & 0xff, (length >>> 8) & 0xff);
    const inverse = ~length & 0xffff;
    blocks.push(inverse & 0xff, (inverse >>> 8) & 0xff);
    for (let index = 0; index < length; index += 1) blocks.push(data[offset + index] ?? 0);
    offset += length;
    if (final) break;
  }
  const checksum = adler32(data);
  blocks.push(
    (checksum >>> 24) & 0xff,
    (checksum >>> 16) & 0xff,
    (checksum >>> 8) & 0xff,
    checksum & 0xff,
  );
  return Uint8Array.from(blocks);
}

function adler32(data: Uint8Array): number {
  let first = 1;
  let second = 0;
  for (const byte of data) {
    first = (first + byte) % 65_521;
    second = (second + first) % 65_521;
  }
  return (second << 16) | first;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const body = concatBytes(typeBytes, data);
  const crc = crc32(body);
  return concatBytes(uint32Bytes(data.length), body, uint32Bytes(crc));
}

function uint32Bytes(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value >>> 0));
  return bytes;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

const boundedDimension = (v: number, m: number): number =>
  Number.isSafeInteger(v) && v >= 0 ? Math.min(m, v) : 0;

const isWhitespace = (v: string): boolean => " \t\n\r".includes(v);
