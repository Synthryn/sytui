import { at } from "../runtime/indexed.ts";
import { ControllerInputError } from "./shared.ts";
import {
  DEFAULT_UNICODE_PROFILE,
  unicodeProfileCellWidth,
  type UnicodeProfileId,
} from "../core/unicode-profile.ts";

let cachedGraphemeSegmenter: Intl.Segmenter | undefined;

// Constructing an Intl.Segmenter loads ICU data (milliseconds); defer it to the first text input.
function graphemeSegmenter(): Intl.Segmenter {
  cachedGraphemeSegmenter ??= new Intl.Segmenter("en", { granularity: "grapheme" });
  return cachedGraphemeSegmenter;
}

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

/** Runtime grapheme boundaries, without terminal geometry. */
export function graphemeSegments(value: string): readonly GraphemeSegment[] {
  if (!value.isWellFormed()) throw new RangeError("text contains malformed UTF-16");
  return Object.freeze(
    [...graphemeSegmenter().segment(value)].map((segment) =>
      Object.freeze({
        start: segment.index,
        end: segment.index + segment.segment.length,
        text: segment.segment,
      }),
    ),
  );
}

export function graphemeMetrics(
  value: string,
  profile: UnicodeProfileId = DEFAULT_UNICODE_PROFILE,
): GraphemeMetrics {
  return calculateMetrics(value, false, profile);
}

function calculateMetrics(
  value: string,
  allowMalformed: boolean,
  profile: UnicodeProfileId,
): GraphemeMetrics {
  if (isIndependentAscii(value)) {
    return Object.freeze({
      boundaries: asciiBoundaries(value.length),
      widths: Object.freeze(Array<number>(value.length).fill(1)),
    });
  }
  if (!allowMalformed && !value.isWellFormed()) {
    throw new ControllerInputError("text could not be segmented into grapheme boundaries");
  }
  const boundaries = [0];
  const widths: number[] = [];
  for (const cluster of allowMalformed ? runtimeGraphemeSegments(value) : graphemeSegments(value)) {
    const previous = boundaries[boundaries.length - 1];
    const end = cluster.end;
    if (previous !== undefined && end > previous) {
      boundaries.push(end);
      widths.push(unicodeProfileCellWidth(cluster.text, profile));
    }
  }
  if (boundaries[boundaries.length - 1] !== value.length) boundaries.push(value.length);
  if (widths.length < boundaries.length - 1) widths.push(1);
  return Object.freeze({
    boundaries: Object.freeze(boundaries),
    widths: Object.freeze(widths),
  });
}

export function graphemeBoundaries(value: string): readonly number[] {
  return calculateMetrics(value, true, DEFAULT_UNICODE_PROFILE).boundaries;
}

function runtimeGraphemeSegments(value: string): readonly GraphemeSegment[] {
  return [...graphemeSegmenter().segment(value)].map((segment) => ({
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

function spliceIndependentBoundaries(
  boundaries: readonly number[],
  start: number,
  end: number,
  insertedLength: number,
): readonly number[] {
  const removedLength = end - start;
  const next: number[] = [];
  next.length = boundaries.length - removedLength + insertedLength;
  for (let index = 0; index <= start + insertedLength; index += 1) next[index] = index;
  const delta = insertedLength - removedLength;
  for (let oldIndex = end + 1; oldIndex < boundaries.length; oldIndex += 1) {
    next[oldIndex + delta] = at(boundaries, oldIndex) + delta;
  }
  return Object.freeze(next);
}

export function incrementalGraphemeMetrics(
  previous: GraphemeMetrics,
  nextValue: string,
  start: number,
  end: number,
  insertedLength: number,
  profile: UnicodeProfileId = DEFAULT_UNICODE_PROFILE,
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
    const local = graphemeMetrics(nextValue.slice(left, right), profile);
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

/** Clusters a browser's Backspace removes whole: emoji, flags, keycaps, joined and toned sequences. */
const WHOLE_CLUSTER = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3\r\n]/u;

/** Where Backspace starts to delete: the whole cluster for emoji, else its last code point. */
export function backspaceStart(value: string, clusterStart: number, cursor: number): number {
  const cluster = value.slice(clusterStart, cursor);
  if (WHOLE_CLUSTER.test(cluster)) return clusterStart;
  const last = Array.from(cluster).at(-1) ?? "";
  return cursor - last.length;
}

export function previousBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[lowerBound(boundaries, cursor) - 1] ?? 0;
}

export function nextBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[upperBound(boundaries, cursor)] ?? boundaries[boundaries.length - 1] ?? cursor;
}

export function cursorBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[lowerBound(boundaries, cursor)] ?? boundaries[boundaries.length - 1] ?? cursor;
}

export function floorGraphemeBoundary(boundaries: readonly number[], cursor: number): number {
  const ceiling = cursorBoundary(boundaries, cursor);
  return ceiling === cursor ? cursor : previousBoundary(boundaries, ceiling);
}

export function lowerBound(
  values: readonly number[],
  target: number,
  start = 0,
  end = values.length,
): number {
  let first = start;
  let last = end;
  while (first < last) {
    const middle = first + Math.floor((last - first) / 2);
    const value = values[middle];
    if (value === undefined || value >= target) last = middle;
    else first = middle + 1;
  }
  return first;
}

export function upperBound(values: readonly number[], target: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const value = values[middle];
    if (value === undefined || value > target) end = middle;
    else start = middle + 1;
  }
  return start;
}
