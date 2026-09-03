import {
  lineCellColumn,
  type TextInputNavigationCache,
  type TextLineRange,
  type TextVisualLineRange,
  visualLineIndexAt,
  visualLineRanges,
} from "./text-input-navigation.ts";
import { textInputCaret, type TextInputCaret } from "./text-input-viewport.ts";

/** Resolve logical or soft-wrapped rows without changing the edit buffer. */
export function textInputLayoutLines(
  value: string,
  boundaries: readonly number[],
  widths: readonly number[],
  width: number,
  wrap: boolean,
  navigation: TextInputNavigationCache,
): readonly TextLineRange[] {
  return wrap ? visualLineRanges(value, boundaries, widths, width) : navigation.lines(value);
}

export function textInputVisualLines(
  value: string,
  boundaries: readonly number[],
  widths: readonly number[],
  width: number,
): readonly TextVisualLineRange[] {
  return visualLineRanges(value, boundaries, widths, width);
}

/** Derive a logical or visual caret from the shared grapheme metrics. */
export function textInputCaretFor(
  value: string,
  boundaries: readonly number[],
  widths: readonly number[],
  cursor: number,
  lines: readonly TextLineRange[],
  wrap: boolean,
  width: number,
  visualLines?: readonly TextVisualLineRange[],
): TextInputCaret {
  if (!wrap) return textInputCaret(value, boundaries, cursor, lines);
  const resolvedLines = visualLines ?? visualLineRanges(value, boundaries, widths, width);
  const lineIndex = visualLineIndexAt(resolvedLines, cursor);
  const line =
    resolvedLines[lineIndex] ?? ({ start: 0, end: value.length } satisfies TextLineRange);
  return Object.freeze({
    line: lineIndex,
    column: lineCellColumn(boundaries, widths, line, cursor, value, width),
  });
}
