import { createElement, useMemo, type ReactElement } from "react";
import { textWidth } from "../shared/utils.ts";
import type { DiffFile, DiffLine } from "./diff-patch.ts";
import { diffRows, type DiffRow, type DiffRowOptions } from "./diff-rows.ts";

interface WidthOptions extends DiffRowOptions {
  readonly mode: "unified" | "split";
  readonly splitMinWidth: number;
  /** The first row drawn and how many. */
  readonly first: number;
  readonly count: number;
  /** Cells of one line-number column; 0 without line numbers. */
  readonly gutter: number;
  /** Cells of the note after a last line without a line break. */
  readonly note: number;
}

/**
 * The cells a split view asks for: two sides as wide as the widest drawn line, and at least the
 * width that keeps the sides apart.
 */
function splitCells(rows: readonly DiffRow[], note: number, extra: number): number {
  const cells = (line: DiffLine | null): number =>
    line === null ? 0 : textWidth(line.text) + (line.noNewline === true ? note : 0);
  let widest = 0;
  for (const row of rows) {
    if (row.kind === "pair") widest = Math.max(widest, cells(row.left), cells(row.right));
  }
  return 2 * (widest + extra);
}

/**
 * In split mode, an element that makes the view as wide as its sides ask. A side starts from no
 * width, so without it a box as wide as its content would measure only the headers. It asks for the
 * same in both forms, or falling back to unified and coming back would never end.
 */
export function useWidthAsked(
  files: readonly DiffFile[],
  rows: readonly DiffRow[],
  options: WidthOptions,
): ReactElement | null {
  const { mode, splitMinWidth, split, context, expanded, fileHeaders, first, count } = options;
  const { gutter, note } = options;
  const asked = useMemo(() => {
    if (mode !== "split" || !Number.isFinite(splitMinWidth)) return 0;
    const drawn = split
      ? rows
      : diffRows(files, { split: true, context, expanded, fileHeaders }).slice(
          first,
          first + count,
        );
    // The marker takes two cells and the gap after a side one.
    return Math.max(splitMinWidth, splitCells(drawn, note, gutter + 3));
  }, [
    mode,
    splitMinWidth,
    split,
    rows,
    files,
    context,
    expanded,
    fileHeaders,
    first,
    count,
    gutter,
    note,
  ]);
  // Draws nothing and takes no row: blanks that break wherever there is less room, as in a
  // Markdown table. Monospace: a blank is a cell wide where text is drawn in pixels too.
  return asked === 0
    ? null
    : createElement(
        "div",
        {
          key: "width",
          className: "h-0 min-w-0 overflow-hidden break-words font-mono",
          "aria-hidden": true,
        },
        "\u00a0".repeat(asked),
      );
}
