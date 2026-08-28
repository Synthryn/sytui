import { ControllerInputError } from "./shared.ts";

const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const markPattern = /^\p{Mark}$/u;
const emojiPattern = /^\p{Extended_Pictographic}$/u;

export function isIndependentAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0x20 || codeUnit > 0x7e) return false;
  }
  return true;
}

export interface GraphemeMetrics {
  readonly boundaries: readonly number[];
  readonly widths: readonly number[];
}

export interface GraphemeSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Segment caller text at runtime grapheme boundaries without terminal geometry. */
export function graphemeSegments(value: string): readonly GraphemeSegment[] {
  if (!isWellFormedUtf16(value)) throw new RangeError("text contains malformed UTF-16");
  return Object.freeze(
    [...graphemeSegmenter.segment(value)].map((segment) =>
      Object.freeze({
        start: segment.index,
        end: segment.index + segment.segment.length,
        text: segment.segment,
      }),
    ),
  );
}

/** Keep bounded metadata on a complete runtime grapheme boundary. */
export function boundedGraphemePrefix(value: string, maximum: number): string {
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || value.length === 0) return "";
  if (value.length <= maximum) return value;
  const segments = runtimeGraphemeSegments(value);
  let end = 0;
  for (const segment of segments) {
    if (segment.end > maximum) break;
    end = segment.end;
  }
  return value.slice(0, end);
}

/** Segment once when callers need both edit boundaries and terminal-cell widths. */
export function graphemeMetrics(value: string): GraphemeMetrics {
  return calculateMetrics(value, false);
}

function calculateMetrics(value: string, allowMalformed: boolean): GraphemeMetrics {
  if (isIndependentAscii(value)) {
    return Object.freeze({
      boundaries: asciiBoundaries(value.length),
      widths: Object.freeze(Array<number>(value.length).fill(1)),
    });
  }
  if (!allowMalformed && !isWellFormedUtf16(value)) {
    throw new ControllerInputError("text could not be segmented into grapheme boundaries");
  }
  const boundaries = [0];
  const widths: number[] = [];
  for (const cluster of allowMalformed ? runtimeGraphemeSegments(value) : graphemeSegments(value)) {
    const previous = boundaries[boundaries.length - 1];
    const end = cluster.end;
    if (previous !== undefined && end > previous) {
      boundaries.push(end);
      widths.push(graphemeColumns(cluster.text));
    }
  }
  if (boundaries[boundaries.length - 1] !== value.length) boundaries.push(value.length);
  if (widths.length < boundaries.length - 1) widths.push(1);
  return Object.freeze({
    boundaries: Object.freeze(boundaries),
    widths: Object.freeze(widths),
  });
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0xd800 || codeUnit > 0xdfff) continue;
    if (codeUnit > 0xdbff) return false;
    const next = value.charCodeAt(index + 1);
    if (next < 0xdc00 || next > 0xdfff) return false;
    index += 1;
  }
  return true;
}

function graphemeColumns(value: string): number {
  if (value.length === 0) return 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (isLineBreak(codePoint)) return 0;
  }
  let columns = 1;
  let regionalIndicators = 0;
  let visible = false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (markPattern.test(character) || codePoint === 0x200d || isVariationSelector(codePoint)) {
      continue;
    }
    visible = true;
    if (isRegionalIndicator(codePoint)) regionalIndicators += 1;
    if (emojiPattern.test(character) || isWideCodePoint(codePoint)) columns = 2;
  }
  if (regionalIndicators >= 2) columns = 2;
  return visible ? columns : 1;
}

function isLineBreak(codePoint: number): boolean {
  return (
    codePoint === 0x0a ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    codePoint === 0x0d ||
    codePoint === 0x85 ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
  );
}

function isVariationSelector(codePoint: number): boolean {
  return (
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) || (codePoint >= 0xe0100 && codePoint <= 0xe01ef)
  );
}

function isRegionalIndicator(codePoint: number): boolean {
  return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}

function isWideCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3040 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff)
  );
}

export function graphemeBoundaries(value: string): readonly number[] {
  return calculateMetrics(value, true).boundaries;
}

function runtimeGraphemeSegments(value: string): readonly GraphemeSegment[] {
  return [...graphemeSegmenter.segment(value)].map((segment) => ({
    start: segment.index,
    end: segment.index + segment.segment.length,
    text: segment.segment,
  }));
}

export function spliceIndependentMetrics(
  previous: GraphemeMetrics,
  start: number,
  end: number,
  insertedLength: number,
): GraphemeMetrics {
  const boundaries = spliceIndependentBoundaries(previous.boundaries, start, end, insertedLength);
  return Object.freeze({
    boundaries,
    widths: Object.freeze(Array<number>(Math.max(0, boundaries.length - 1)).fill(1)),
  });
}

export function spliceIndependentBoundaries(
  boundaries: readonly number[],
  start: number,
  end: number,
  insertedLength: number,
): readonly number[] {
  const removedLength = end - start;
  const nextLength = boundaries.length - removedLength + insertedLength;
  const next: number[] = [];
  next.length = nextLength;
  let index = 0;
  while (index <= start) {
    next[index] = index;
    index += 1;
  }
  while (index <= start + insertedLength) {
    next[index] = index;
    index += 1;
  }
  const delta = insertedLength - removedLength;
  for (let oldIndex = end + 1; oldIndex < boundaries.length; oldIndex += 1) {
    next[oldIndex + delta] = boundaries[oldIndex] + delta;
  }
  return Object.freeze(next);
}

export function incrementalGraphemeBoundaries(
  previous: readonly number[],
  nextValue: string,
  start: number,
  end: number,
  insertedLength: number,
): readonly number[] {
  return incrementalGraphemeMetrics(
    { boundaries: previous, widths: previous.slice(0, -1).map(() => 1) },
    nextValue,
    start,
    end,
    insertedLength,
  ).boundaries;
}

export function incrementalGraphemeMetrics(
  previous: GraphemeMetrics,
  nextValue: string,
  start: number,
  end: number,
  insertedLength: number,
): GraphemeMetrics {
  const clusterCount = previous.boundaries.length - 1;
  const startIndex = lowerBound(previous.boundaries, start);
  const endIndex = lowerBound(previous.boundaries, end);
  let leftIndex = Math.max(0, startIndex - 1);
  let rightIndex = Math.min(clusterCount, endIndex + 1);
  const delta = insertedLength - (end - start);

  while (true) {
    const left = previous.boundaries[leftIndex] ?? 0;
    const oldRight =
      previous.boundaries[rightIndex] ?? previous.boundaries[previous.boundaries.length - 1] ?? 0;
    const right = oldRight + delta;
    const local = graphemeMetrics(nextValue.slice(left, right));
    const leftStable =
      leftIndex === 0 ||
      local.boundaries[1] === (previous.boundaries[leftIndex + 1] ?? left) - left;
    const lastLocalIndex = local.boundaries.length - 2;
    const rightStable =
      rightIndex === clusterCount ||
      local.boundaries[lastLocalIndex] ===
        right - (oldRight - (previous.boundaries[rightIndex - 1] ?? oldRight)) - left;
    if ((leftStable && rightStable) || (leftIndex === 0 && rightIndex === clusterCount)) {
      return spliceLocalMetrics(previous, local, leftIndex, rightIndex, delta);
    }
    if (!leftStable && leftIndex > 0) leftIndex -= 1;
    if (!rightStable && rightIndex < clusterCount) rightIndex += 1;
  }
}

function spliceLocalMetrics(
  previous: GraphemeMetrics,
  local: GraphemeMetrics,
  leftIndex: number,
  rightIndex: number,
  delta: number,
): GraphemeMetrics {
  const left = previous.boundaries[leftIndex] ?? 0;
  const nextBoundaries: number[] = previous.boundaries.slice(0, leftIndex + 1);
  for (let index = 1; index < local.boundaries.length; index += 1) {
    const boundary = local.boundaries[index];
    if (boundary !== undefined) nextBoundaries.push(left + boundary);
  }
  for (let index = rightIndex + 1; index < previous.boundaries.length; index += 1) {
    const boundary = previous.boundaries[index];
    if (boundary !== undefined) nextBoundaries.push(boundary + delta);
  }
  const nextWidths: number[] = previous.widths.slice(0, leftIndex);
  nextWidths.push(...local.widths);
  nextWidths.push(...previous.widths.slice(rightIndex));
  return Object.freeze({
    boundaries: Object.freeze(nextBoundaries),
    widths: Object.freeze(nextWidths),
  });
}

function asciiBoundaries(length: number): readonly number[] {
  const boundaries: number[] = [];
  for (let index = 0; index <= length; index += 1) boundaries.push(index);
  return Object.freeze(boundaries);
}

export function previousBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[lowerBound(boundaries, cursor) - 1] ?? 0;
}

export function nextBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[upperBound(boundaries, cursor)] ?? boundaries[boundaries.length - 1] ?? cursor;
}

export function cursorBoundary(boundaries: readonly number[], cursor: number): number {
  const index = lowerBound(boundaries, cursor);
  return boundaries[index] === cursor
    ? cursor
    : (boundaries[index] ?? boundaries[boundaries.length - 1] ?? cursor);
}

export function floorGraphemeBoundary(boundaries: readonly number[], cursor: number): number {
  const ceiling = cursorBoundary(boundaries, cursor);
  return ceiling === cursor ? cursor : previousBoundary(boundaries, ceiling);
}

export function ceilingGraphemeBoundary(boundaries: readonly number[], cursor: number): number {
  return cursorBoundary(boundaries, cursor);
}

function lowerBound(boundaries: readonly number[], value: number): number {
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const boundary = boundaries[middle];
    if (boundary === undefined || boundary >= value) end = middle;
    else start = middle + 1;
  }
  return start;
}

function upperBound(boundaries: readonly number[], value: number): number {
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const boundary = boundaries[middle];
    if (boundary === undefined || boundary > value) end = middle;
    else start = middle + 1;
  }
  return start;
}
