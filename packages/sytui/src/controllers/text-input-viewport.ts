import { lineColumn, lineIndexAt, type TextLineRange } from "./text-input-navigation.ts";
import { isFiniteInteger } from "./shared.ts";
import { lowerBound } from "./text-input-graphemes.ts";

export const MAX_TEXT_INPUT_VIEWPORT_DIMENSION = 65_536;

export const DEFAULT_TEXT_INPUT_VIEWPORT = Object.freeze({
  width: 80,
  height: 24,
});

export interface TextInputViewport {
  readonly topLine: number;
  /** Counted in graphemes, not cells. */
  readonly leftColumn: number;
  readonly width: number;
  readonly height: number;
}

export interface TextInputViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface TextInputCaret {
  /** Visual line; the logical line when wrapping is off. */
  readonly line: number;
  /** Grapheme column, or terminal-cell column on a wrapped line. */
  readonly column: number;
}

export interface TextInputVisualMetrics {
  readonly boundaries: readonly number[];
  readonly widths: readonly number[];
  readonly cellOffsets?: readonly number[];
  readonly independentAscii?: boolean;
}

export function textInputViewport(
  size: TextInputViewportSize = DEFAULT_TEXT_INPUT_VIEWPORT,
): TextInputViewport {
  return Object.freeze({
    topLine: 0,
    leftColumn: 0,
    width: size.width,
    height: size.height,
  });
}

export function revealTextInputCaret(
  viewport: TextInputViewport,
  caret: TextInputCaret,
  lineCount: number,
  metrics: TextInputVisualMetrics,
  lines: readonly TextLineRange[],
): TextInputViewport {
  const maxTopLine = Math.max(0, lineCount - viewport.height);
  const topLine = Math.min(
    maxTopLine,
    caret.line < viewport.topLine
      ? caret.line
      : caret.line >= viewport.topLine + viewport.height
        ? caret.line - viewport.height + 1
        : viewport.topLine,
  );
  const leftColumn = revealVisualColumn(viewport, caret, metrics, lines);
  return Object.freeze({ ...viewport, topLine, leftColumn });
}

function revealGraphemeColumn(viewport: TextInputViewport, caret: TextInputCaret): number {
  return caret.column < viewport.leftColumn
    ? caret.column
    : caret.column >= viewport.leftColumn + viewport.width
      ? caret.column - viewport.width + 1
      : viewport.leftColumn;
}

// The public caret counts graphemes, so wide clusters must be measured in cells here or the
// caret ends up past the right edge.
function revealVisualColumn(
  viewport: TextInputViewport,
  caret: TextInputCaret,
  metrics: TextInputVisualMetrics,
  lines: readonly TextLineRange[],
): number {
  if (metrics.independentAscii === true) return revealGraphemeColumn(viewport, caret);
  const line = lines[caret.line];
  if (line === undefined) return revealGraphemeColumn(viewport, caret);
  const visual = visualLineMetrics(line, metrics);
  const count = visual.endIndex - visual.startIndex;
  const caretIndex = Math.min(caret.column, count);
  const currentIndex = Math.min(viewport.leftColumn, count);
  const baseCell = visual.cellOffsets[visual.startIndex] ?? 0;
  const caretCell = (visual.cellOffsets[visual.startIndex + caretIndex] ?? baseCell) - baseCell;
  const currentCell = (visual.cellOffsets[visual.startIndex + currentIndex] ?? baseCell) - baseCell;
  if (caretCell < currentCell) return caret.column;
  if (caretCell - currentCell < viewport.width) return currentIndex;
  const targetCell = baseCell + caretCell - viewport.width + 1;
  const startIndex = lowerBound(
    visual.cellOffsets,
    targetCell,
    visual.startIndex,
    visual.endIndex + 1,
  );
  return Math.min(count, Math.max(currentIndex, startIndex - visual.startIndex));
}

interface VisualLineMetrics {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly cellOffsets: readonly number[];
}

function visualLineMetrics(
  line: TextLineRange,
  metrics: TextInputVisualMetrics,
): VisualLineMetrics {
  const start = lowerBound(metrics.boundaries, line.start);
  const end = lowerBound(metrics.boundaries, line.end);
  if (metrics.cellOffsets !== undefined) {
    return { startIndex: start, endIndex: end, cellOffsets: metrics.cellOffsets };
  }
  const offsets = Array.from<number>({ length: end - start + 1 });
  offsets[0] = 0;
  for (let index = start; index < end; index += 1) {
    offsets[index - start + 1] = (offsets[index - start] ?? 0) + (metrics.widths[index] ?? 0);
  }
  return { startIndex: 0, endIndex: end - start, cellOffsets: offsets };
}

export function clampTextInputViewport(
  viewport: TextInputViewport,
  lineCount: number,
  topLine: number,
  leftColumn: number,
): TextInputViewport {
  return Object.freeze({
    ...viewport,
    topLine: Math.min(Math.max(0, topLine), Math.max(0, lineCount - viewport.height)),
    leftColumn: Math.max(0, leftColumn),
  });
}

export function textInputCaret(
  value: string,
  boundaries: readonly number[],
  cursor: number,
  lines: readonly TextLineRange[],
): TextInputCaret {
  const lineIndex = lineIndexAt(lines, cursor);
  const line = lines[lineIndex] ?? ({ start: 0, end: value.length } satisfies TextLineRange);
  return Object.freeze({
    line: lineIndex,
    column: lineColumn(boundaries, line, cursor),
  });
}

export function sameTextInputCaret(left: TextInputCaret, right: TextInputCaret): boolean {
  return left.line === right.line && left.column === right.column;
}

export function sameTextInputViewport(left: TextInputViewport, right: TextInputViewport): boolean {
  return (
    left.topLine === right.topLine &&
    left.leftColumn === right.leftColumn &&
    left.width === right.width &&
    left.height === right.height
  );
}

export function isValidTextInputViewportSize(size: TextInputViewportSize): boolean {
  return (
    isFiniteInteger(size.width) &&
    isFiniteInteger(size.height) &&
    size.width >= 1 &&
    size.height >= 1 &&
    size.width <= MAX_TEXT_INPUT_VIEWPORT_DIMENSION &&
    size.height <= MAX_TEXT_INPUT_VIEWPORT_DIMENSION
  );
}
