export interface TextLineRange {
  readonly start: number;
  readonly end: number;
}

/** A grapheme-safe visual row derived from one logical line. */
export interface TextVisualLineRange extends TextLineRange {
  /** Logical line containing this visual row. */
  readonly logicalLine: number;
  /** Terminal cells occupied by the row before clipping. */
  readonly width: number;
  /** True when the row ends because of the soft-wrap width. */
  readonly softWrap: boolean;
}

export interface TextWordSegment {
  readonly index: number;
  readonly segment: string;
  readonly isWordLike: boolean;
}

export interface TextWordRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Word movement is explicit because host text systems disagree about what a
 * word is.  `unicode` follows the runtime's Unicode word-break tables and
 * keeps punctuation as separate stops; `whitespace` treats every non-space
 * run as one word, which is useful for shell-like input.
 */
export type TextInputWordPolicy = "unicode" | "whitespace";

export const DEFAULT_TEXT_INPUT_WORD_POLICY: TextInputWordPolicy = "unicode";

export class TextInputNavigationCache {
  #value: string | undefined;
  #lines: readonly TextLineRange[] | undefined;
  #words: readonly TextWordSegment[] | undefined;

  lines(value: string): readonly TextLineRange[] {
    this.reset(value);
    return this.#lines ?? [];
  }

  words(value: string): readonly TextWordSegment[] {
    this.reset(value);
    this.#words ??= wordSegments(value);
    return this.#words;
  }

  private reset(value: string): void {
    if (this.#value === value) return;
    this.#value = value;
    this.#lines = lineRanges(value);
    this.#words = undefined;
  }
}

export interface VerticalCursor {
  readonly cursor: number;
  readonly column: number;
}

/** Matches the tab stop used by the default native Unicode profile. */
const TEXT_INPUT_TAB_SIZE = 4;

let cachedWordSegmenter: Intl.Segmenter | undefined;

// Constructing an Intl.Segmenter loads ICU data (milliseconds); defer it to the first word motion.
function wordSegmenter(): Intl.Segmenter {
  cachedWordSegmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
  return cachedWordSegmenter;
}
const punctuation = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/u;
const punctuationGlobal = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/gu;
const wordBoundaryRisk = /[\s_(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/u;

export function lineRanges(value: string): readonly TextLineRange[] {
  const lines: TextLineRange[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const breakLength = lineBreakLength(value, index);
    if (breakLength === 0) continue;
    lines.push(Object.freeze({ start, end: index }));
    index += breakLength - 1;
    start = index + 1;
  }
  lines.push(Object.freeze({ start, end: value.length }));
  return Object.freeze(lines);
}

function lineBreakLength(value: string, index: number): number {
  const codePoint = value.codePointAt(index);
  if (codePoint === undefined) return 0;
  if (codePoint === 0x0d) return value.codePointAt(index + 1) === 0x0a ? 2 : 1;
  return codePoint === 0x0a ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    codePoint === 0x85 ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
    ? 1
    : 0;
}

/** Segment a value once so repeated word motions do not re-scan its prefix. */
function wordSegments(value: string): readonly TextWordSegment[] {
  return Object.freeze(
    [...wordSegmenter().segment(value)].map((segment) =>
      Object.freeze({
        index: segment.index,
        segment: segment.segment,
        isWordLike: segment.isWordLike === true,
      }),
    ),
  );
}

export function lineIndexAt(lines: readonly TextLineRange[], cursor: number): number {
  let start = 0;
  let end = lines.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const line = lines[middle];
    if (line === undefined || line.start > cursor) end = middle;
    else start = middle + 1;
  }
  return Math.max(0, start - 1);
}

export function lineColumn(
  boundaries: readonly number[],
  line: TextLineRange,
  cursor: number,
): number {
  const first = lowerBound(boundaries, line.start);
  const last = upperBound(boundaries, line.end) - 1;
  const current = lowerBound(boundaries, Math.min(cursor, line.end));
  return Math.max(0, Math.min(current - first, last - first));
}

/** Return the terminal-cell column for a grapheme-safe cursor. */
export function lineCellColumn(
  boundaries: readonly number[],
  widths: readonly number[],
  line: TextLineRange,
  cursor: number,
  value = "",
  columns = Number.MAX_SAFE_INTEGER,
): number {
  const first = lowerBound(boundaries, line.start);
  const last = Math.max(first, lowerBound(boundaries, line.end));
  const current = Math.max(first, Math.min(lowerBound(boundaries, cursor), last));
  let column = 0;
  for (let index = first; index < current; index += 1) {
    column += visualClusterWidth(value, boundaries, widths, index, column, columns);
  }
  return column;
}

function cursorAtColumn(
  boundaries: readonly number[],
  line: TextLineRange,
  column: number,
): number {
  const first = lowerBound(boundaries, line.start);
  const last = upperBound(boundaries, line.end) - 1;
  const target = Math.max(first, Math.min(first + Math.max(0, column), last));
  return boundaries[target] ?? line.end;
}

/** Resolve a terminal-cell column without placing a cursor inside a grapheme. */
export function cursorAtCellColumn(
  boundaries: readonly number[],
  widths: readonly number[],
  line: TextLineRange,
  column: number,
  value = "",
  columns = Number.MAX_SAFE_INTEGER,
): number {
  const first = lowerBound(boundaries, line.start);
  const last = Math.max(first, lowerBound(boundaries, line.end));
  const target = Math.max(0, column);
  let current = 0;
  for (let index = first; index < last; index += 1) {
    const width = visualClusterWidth(value, boundaries, widths, index, current, columns);
    if (target <= current) return boundaries[index] ?? line.start;
    if (target < current + width) {
      return boundaries[index + (target - current >= Math.ceil(width / 2) ? 1 : 0)] ?? line.end;
    }
    current += width;
  }
  return boundaries[last] ?? line.end;
}

/** A cluster that belongs to a word: anything but whitespace. */
function isWordCluster(value: string, boundaries: readonly number[], index: number): boolean {
  const start = boundaries[index];
  const end = boundaries[index + 1];
  return start !== undefined && end !== undefined && /\S/u.test(value.slice(start, end));
}

/** Build visual rows while retaining hard-newline and source-offset semantics. */
export function visualLineRanges(
  value: string,
  boundaries: readonly number[],
  widths: readonly number[],
  columns: number,
  wordWrap = false,
): readonly TextVisualLineRange[] {
  const widthLimit = Math.max(1, Math.trunc(columns));
  const visual: TextVisualLineRange[] = [];
  for (const [logicalLine, line] of lineRanges(value).entries()) {
    const first = lowerBound(boundaries, line.start);
    const last = Math.max(first, lowerBound(boundaries, line.end));
    if (first >= last) {
      visual.push(
        Object.freeze({
          start: line.start,
          end: line.end,
          logicalLine,
          width: 0,
          softWrap: false,
        }),
      );
      continue;
    }
    let start = first;
    while (start < last) {
      let cursor = start;
      let occupied = 0;
      while (cursor < last) {
        if (
          wordWrap &&
          occupied > 0 &&
          isWordCluster(value, boundaries, cursor) &&
          !(cursor > first && isWordCluster(value, boundaries, cursor - 1))
        ) {
          // A word that would straddle the row end moves whole to the next row; one wider
          // than a row still breaks by cell. The native layout applies the same rule.
          let wordWidth = 0;
          for (let at = cursor; at < last && isWordCluster(value, boundaries, at); at += 1) {
            wordWidth += visualClusterWidth(value, boundaries, widths, at, 0, widthLimit);
          }
          if (occupied + wordWidth > widthLimit && wordWidth <= widthLimit) break;
        }
        const clusterWidth = visualClusterWidth(
          value,
          boundaries,
          widths,
          cursor,
          occupied,
          widthLimit,
        );
        if (occupied + clusterWidth > widthLimit && cursor > start) break;
        occupied += clusterWidth;
        cursor += 1;
      }
      let end = cursor;
      let rowWidth = occupied;
      if (end <= start) {
        end = Math.min(last, start + 1);
        rowWidth = visualClusterWidth(value, boundaries, widths, start, 0, widthLimit);
      }
      const rowStart = boundaries[start] ?? line.start;
      const rowEnd = boundaries[end] ?? line.end;
      visual.push(
        Object.freeze({
          start: rowStart,
          end: rowEnd,
          logicalLine,
          width: rowWidth,
          softWrap: rowEnd < line.end,
        }),
      );
      start = end;
    }
  }
  return Object.freeze(visual);
}

/** Find a visual row, keeping a wrap boundary attached to the preceding row. */
export function visualLineIndexAt(lines: readonly TextVisualLineRange[], cursor: number): number {
  if (lines.length === 0) return 0;
  let index = lineIndexAt(lines, cursor);
  while (
    index > 0 &&
    lines[index - 1]?.end === cursor &&
    lines[index - 1]?.logicalLine === lines[index]?.logicalLine
  ) {
    index -= 1;
  }
  return index;
}

/** Move between visual rows while preserving a terminal-cell preferred column. */
export function moveVerticallyVisual(
  lines: readonly TextVisualLineRange[],
  boundaries: readonly number[],
  widths: readonly number[],
  cursor: number,
  direction: -1 | 1,
  preferredColumn: number | undefined,
  value = "",
  columns = Number.MAX_SAFE_INTEGER,
): VerticalCursor {
  let currentLine = visualLineIndexAt(lines, cursor);
  const wrappedBoundary =
    direction === 1 &&
    lines[currentLine + 1]?.start === cursor &&
    lines[currentLine + 1]?.logicalLine === lines[currentLine]?.logicalLine;
  if (wrappedBoundary) currentLine += 1;
  const current = lines[currentLine];
  if (current === undefined) return { cursor, column: preferredColumn ?? 0 };
  const currentColumn = lineCellColumn(
    boundaries,
    widths,
    wrappedBoundary ? (lines[currentLine - 1] ?? current) : current,
    cursor,
    value,
    columns,
  );
  const column = preferredColumn ?? currentColumn;
  const targetLine = lines[currentLine + direction];
  if (targetLine === undefined) return { cursor, column };
  return {
    cursor: cursorAtCellColumn(boundaries, widths, targetLine, column, value, columns),
    column,
  };
}

export function visualClusterWidth(
  value: string,
  boundaries: readonly number[],
  widths: readonly number[],
  index: number,
  column: number,
  columns: number,
): number {
  const start = boundaries[index];
  const end = boundaries[index + 1];
  const text = start === undefined || end === undefined ? "" : value.slice(start, end);
  if (text === "\t") {
    const tabWidth = TEXT_INPUT_TAB_SIZE - (column % TEXT_INPUT_TAB_SIZE);
    return tabWidth > columns ? 1 : tabWidth;
  }
  const width = Math.max(1, widths[index] ?? 1);
  return width > columns ? 1 : width;
}

export function moveVertically(
  lines: readonly TextLineRange[],
  boundaries: readonly number[],
  cursor: number,
  direction: -1 | 1,
  preferredColumn: number | undefined,
): VerticalCursor {
  const currentLine = lineIndexAt(lines, cursor);
  const current = lines[currentLine];
  if (current === undefined) return { cursor, column: preferredColumn ?? 0 };
  const currentColumn = lineColumn(boundaries, current, cursor);
  const column = preferredColumn ?? currentColumn;
  const targetLine = lines[currentLine + direction];
  if (targetLine === undefined) return { cursor, column };
  return {
    cursor: cursorAtColumn(boundaries, targetLine, column),
    column,
  };
}

export function findWordBackward(
  text: string,
  cursor: number,
  segments = wordSegments(text),
  policy: TextInputWordPolicy = DEFAULT_TEXT_INPUT_WORD_POLICY,
): number {
  const boundedCursor = boundedTextOffset(text, cursor);
  if (policy === "whitespace") return findWhitespaceBackward(text, boundedCursor);
  if (boundedCursor <= 0) return 0;
  if (wordBoundaryRiskAt(segments, boundedCursor, "backward")) {
    return findWordBackwardUncached(text, boundedCursor);
  }
  let nextCursor = boundedCursor;
  let segmentIndex = lowerWordSegmentIndex(segments, boundedCursor) - 1;
  let segment = prefixWordSegment(segments[segmentIndex], text, boundedCursor);
  while (segment !== undefined) {
    if (!isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segmentIndex -= 1;
    segment = segments[segmentIndex];
  }
  if (segment === undefined) return nextCursor;
  if (segment.isWordLike) {
    const matches = [...segment.segment.matchAll(punctuationGlobal)];
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const match = matches[index];
      if (match !== undefined && match.index + match[0].length < segment.segment.length) {
        return segment.index + match.index + match[0].length;
      }
    }
    return segment.index;
  }
  while (segment !== undefined) {
    if (segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segmentIndex -= 1;
    segment = segments[segmentIndex];
  }
  return nextCursor;
}

export function findWordForward(
  text: string,
  cursor: number,
  segments = wordSegments(text),
  policy: TextInputWordPolicy = DEFAULT_TEXT_INPUT_WORD_POLICY,
): number {
  const boundedCursor = boundedTextOffset(text, cursor);
  if (policy === "whitespace") return findWhitespaceForward(text, boundedCursor);
  if (boundedCursor >= text.length) return text.length;
  if (wordBoundaryRiskAt(segments, boundedCursor, "forward")) {
    return findWordForwardUncached(text, boundedCursor);
  }
  let segmentIndex = firstWordSegmentAfter(segments, boundedCursor);
  let segment = suffixWordSegment(segments[segmentIndex], text, boundedCursor);
  let nextCursor = boundedCursor;
  while (segment !== undefined) {
    if (!isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    segmentIndex += 1;
    segment = segments[segmentIndex];
  }
  if (segment === undefined) return nextCursor;
  if (segment.isWordLike) {
    const match = punctuation.exec(segment.segment);
    return nextCursor + (match?.index ?? segment.segment.length);
  }
  while (segment !== undefined) {
    if (segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    segmentIndex += 1;
    segment = segments[segmentIndex];
  }
  return nextCursor;
}

/** Resolve a double-click position to one bounded, non-empty word range. */
export function wordRangeAt(
  text: string,
  cursor: number,
  segments = wordSegments(text),
  policy: TextInputWordPolicy = DEFAULT_TEXT_INPUT_WORD_POLICY,
): TextWordRange | undefined {
  if (text.length === 0) return undefined;
  const boundedCursor = boundedTextOffset(text, cursor);
  const probe =
    boundedCursor < text.length
      ? boundedCursor
      : (previousCodePoint(text, boundedCursor)?.index ?? boundedCursor);
  const current = nextCodePoint(text, probe);
  if (current === undefined) return undefined;
  if (isWhitespace(current.value)) {
    let start = probe;
    while (start > 0) {
      const previous = previousCodePoint(text, start);
      if (previous === undefined || !isWhitespace(previous.value)) break;
      start = previous.index;
    }
    let end = current.index;
    while (end < text.length) {
      const next = nextCodePoint(text, end);
      if (next === undefined || !isWhitespace(next.value)) break;
      end = next.index;
    }
    return Object.freeze({ start, end });
  }
  if (policy === "whitespace") {
    let start = probe;
    while (start > 0) {
      const previous = previousCodePoint(text, start);
      if (previous === undefined || isWhitespace(previous.value)) break;
      start = previous.index;
    }
    let end = current.index;
    while (end < text.length) {
      const next = nextCodePoint(text, end);
      if (next === undefined || isWhitespace(next.value)) break;
      end = next.index;
    }
    return Object.freeze({ start, end });
  }
  const segment = wordSegmentAt(segments, probe);
  if (segment === undefined) return undefined;
  const segmentEnd = segment.index + segment.segment.length;
  if (!segment.isWordLike) {
    return Object.freeze({ start: segment.index, end: segmentEnd });
  }
  const start = findWordBackward(text, segmentEnd, segments, policy);
  const end = findWordForward(text, start, segments, policy);
  if (end <= start) return undefined;
  return Object.freeze({ start, end });
}

function wordSegmentAt(
  segments: readonly TextWordSegment[],
  offset: number,
): TextWordSegment | undefined {
  let start = 0;
  let end = segments.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const segment = segments[middle];
    if (segment === undefined || segment.index > offset) end = middle;
    else if (segment.index + segment.segment.length <= offset) start = middle + 1;
    else return segment;
  }
  return undefined;
}

function lowerWordSegmentIndex(segments: readonly TextWordSegment[], value: number): number {
  let start = 0;
  let end = segments.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const segment = segments[middle];
    if (segment === undefined || segment.index >= value) end = middle;
    else start = middle + 1;
  }
  return start;
}

function firstWordSegmentAfter(segments: readonly TextWordSegment[], cursor: number): number {
  let start = 0;
  let end = segments.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const segment = segments[middle];
    if (segment === undefined || segment.index + segment.segment.length > cursor) end = middle;
    else start = middle + 1;
  }
  return start;
}

function prefixWordSegment(
  segment: TextWordSegment | undefined,
  text: string,
  cursor: number,
): TextWordSegment | undefined {
  if (segment === undefined) return undefined;
  const end = segment.index + segment.segment.length;
  if (segment.index >= cursor || end <= cursor) return segment;
  return {
    index: segment.index,
    segment: text.slice(segment.index, cursor),
    isWordLike: segment.isWordLike,
  };
}

function suffixWordSegment(
  segment: TextWordSegment | undefined,
  text: string,
  cursor: number,
): TextWordSegment | undefined {
  if (segment === undefined) return undefined;
  const end = segment.index + segment.segment.length;
  if (segment.index >= cursor || end <= cursor) return segment;
  return {
    index: cursor,
    segment: text.slice(cursor, end),
    isWordLike: segment.isWordLike,
  };
}

function wordBoundaryRiskAt(
  segments: readonly TextWordSegment[],
  cursor: number,
  direction: "backward" | "forward",
): boolean {
  const index =
    direction === "backward"
      ? lowerWordSegmentIndex(segments, cursor) - 1
      : firstWordSegmentAfter(segments, cursor);
  const segment = segments[index];
  return segment !== undefined && wordBoundaryRisk.test(segment.segment);
}

function findWordBackwardUncached(text: string, cursor: number): number {
  const segments = [...wordSegmenter().segment(text.slice(0, cursor))];
  let nextCursor = cursor;
  while (segments.length > 0) {
    const segment = segments[segments.length - 1];
    if (segment === undefined || !isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segments.pop();
  }
  const last = segments[segments.length - 1];
  if (last === undefined) return nextCursor;
  if (last.isWordLike) {
    const matches = [...last.segment.matchAll(punctuationGlobal)];
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const match = matches[index];
      if (match !== undefined && match.index + match[0].length < last.segment.length) {
        return last.index + match.index + match[0].length;
      }
    }
    return last.index;
  }
  if (isWhitespace(last.segment)) return nextCursor;
  while (segments.length > 0) {
    const segment = segments[segments.length - 1];
    if (segment === undefined || segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segments.pop();
  }
  return nextCursor;
}

function findWordForwardUncached(text: string, cursor: number): number {
  const segments = wordSegmenter().segment(text.slice(cursor));
  const iterator = segments[Symbol.iterator]();
  let next = iterator.next();
  let nextCursor = cursor;
  while (!next.done) {
    const segment = next.value;
    if (segment === undefined || !isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    next = iterator.next();
  }
  if (next.done) return nextCursor;
  const first = next.value;
  if (first.isWordLike) {
    const match = punctuation.exec(first.segment);
    return nextCursor + (match?.index ?? first.segment.length);
  }
  if (isWhitespace(first.segment)) return nextCursor;
  while (!next.done) {
    const segment = next.value;
    if (segment === undefined || segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    next = iterator.next();
  }
  return nextCursor;
}

function isWhitespace(value: string): boolean {
  return value.length > 0 && /^\s+$/u.test(value);
}

function findWhitespaceBackward(text: string, cursor: number): number {
  let index = cursor;
  while (index > 0) {
    const previous = previousCodePoint(text, index);
    if (previous === undefined || !isWhitespace(previous.value)) break;
    index = previous.index;
  }
  while (index > 0) {
    const previous = previousCodePoint(text, index);
    if (previous === undefined || isWhitespace(previous.value)) break;
    index = previous.index;
  }
  return index;
}

function findWhitespaceForward(text: string, cursor: number): number {
  let index = cursor;
  while (index < text.length) {
    const next = nextCodePoint(text, index);
    if (next === undefined || !isWhitespace(next.value)) break;
    index = next.index;
  }
  while (index < text.length) {
    const next = nextCodePoint(text, index);
    if (next === undefined || isWhitespace(next.value)) break;
    index = next.index;
  }
  return index;
}

function previousCodePoint(
  text: string,
  index: number,
): Readonly<{ readonly index: number; readonly value: string }> | undefined {
  if (index <= 0) return undefined;
  const codeUnit = text.charCodeAt(index - 1);
  if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff && index > 1) {
    const lead = text.charCodeAt(index - 2);
    if (lead >= 0xd800 && lead <= 0xdbff) {
      return { index: index - 2, value: text.slice(index - 2, index) };
    }
  }
  return { index: index - 1, value: text.slice(index - 1, index) };
}

function nextCodePoint(
  text: string,
  index: number,
): Readonly<{ readonly index: number; readonly value: string }> | undefined {
  if (index >= text.length) return undefined;
  const codeUnit = text.charCodeAt(index);
  if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && index + 1 < text.length) {
    const trail = text.charCodeAt(index + 1);
    if (trail >= 0xdc00 && trail <= 0xdfff) {
      return { index: index + 2, value: text.slice(index, index + 2) };
    }
  }
  return { index: index + 1, value: text.slice(index, index + 1) };
}

function boundedTextOffset(text: string, cursor: number): number {
  if (!Number.isFinite(cursor)) return 0;
  return Math.min(text.length, Math.max(0, Math.trunc(cursor)));
}

function lowerBound(values: readonly number[], value: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const current = values[middle];
    if (current === undefined || current >= value) end = middle;
    else start = middle + 1;
  }
  return start;
}

function upperBound(values: readonly number[], value: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const current = values[middle];
    if (current === undefined || current > value) end = middle;
    else start = middle + 1;
  }
  return start;
}
