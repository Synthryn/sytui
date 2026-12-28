import {
  lineCellColumn,
  type TextLineRange,
  type TextVisualLineRange,
  visualLineIndexAt,
} from "./text-input-navigation.ts";
import { textInputCaret, type TextInputCaret } from "./text-input-viewport.ts";

/** `true` wraps by cell, `"word"` before whole words. */
export type TextInputWrap = boolean | "word";

/** `visualLines` are the soft-wrapped rows, or `undefined` when wrapping is off. */
export function textInputCaretFor(
  value: string,
  boundaries: readonly number[],
  widths: readonly number[],
  cursor: number,
  lines: readonly TextLineRange[],
  width: number,
  visualLines: readonly TextVisualLineRange[] | undefined,
  startsRow = false,
): TextInputCaret {
  if (visualLines === undefined) return textInputCaret(value, boundaries, cursor, lines);
  const lineIndex = visualLineIndexAt(visualLines, cursor, startsRow);
  const line = visualLines[lineIndex] ?? ({ start: 0, end: value.length } satisfies TextLineRange);
  return Object.freeze({
    line: lineIndex,
    column: lineCellColumn(boundaries, widths, line, cursor, value, width),
  });
}
