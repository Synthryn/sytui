import { cssRawSlice, type CssOffsetMap } from "./css-result.ts";

export interface CssSourcePosition {
  /** UTF-8 byte offset from the start of the source. */
  readonly offset: number;
  /** One-based source line. */
  readonly line: number;
  /** One-based UTF-16 column within the source line. */
  readonly column: number;
}

/** A byte-preserving source map shared by every node in a parsed stylesheet. */
export interface CssSourceMap {
  readonly source: string;
  readonly bytes: number;
  readonly byteOffsets: Uint32Array;
  readonly lineStarts: Uint32Array;
  readonly positionAt: (offset: number) => CssSourcePosition;
  readonly slice: (start: number, end: number) => string;
}

export function createCssSourceMap(offsets: CssOffsetMap): CssSourceMap {
  const starts: number[] = [0];
  for (let index = 0; index < offsets.source.length; index += 1) {
    const character = offsets.source[index];
    if (character === "\r") {
      if (offsets.source[index + 1] === "\n") index += 1;
      starts.push(offsets.byteOffsets[index + 1] ?? offsets.bytes);
    } else if (character === "\n" || character === "\f") {
      starts.push(offsets.byteOffsets[index + 1] ?? offsets.bytes);
    }
  }
  const lineStarts = Uint32Array.from(starts);
  return Object.freeze({
    source: offsets.source,
    bytes: offsets.bytes,
    byteOffsets: offsets.byteOffsets,
    lineStarts,
    positionAt(offset: number): CssSourcePosition {
      const bounded = Math.max(0, Math.min(offset, offsets.bytes));
      const lineIndex = findLine(lineStarts, bounded);
      const lineStart = lineStarts[lineIndex] ?? 0;
      return Object.freeze({
        offset: bounded,
        line: lineIndex + 1,
        column: unitAt(offsets.byteOffsets, bounded) - unitAt(offsets.byteOffsets, lineStart) + 1,
      });
    },
    slice(start: number, end: number): string {
      return cssRawSlice(offsets.source, start, end, offsets);
    },
  });
}

function findLine(starts: Uint32Array, offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

function unitAt(bytes: Uint32Array, offset: number): number {
  let low = 0;
  let high = bytes.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((bytes[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}
