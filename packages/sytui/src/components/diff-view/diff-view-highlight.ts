import {
  HIGHLIGHT_MAX_WINDOW_LINES,
  type HighlightResult,
  type HighlightToken,
  type MarkupProvider,
} from "../../jsx/index.ts";
import type { DiffHunk, DiffLine } from "./diff-patch.ts";
import type { DiffRow } from "./diff-rows.ts";

export type Side = "old" | "new";

/** The highlighted window of one side of one hunk. */
interface HighlightedSide {
  /** Zero-based index, among the side's lines, of the window's first line. */
  readonly first: number;
  readonly result: HighlightResult;
}

/** The windows highlighted for the drawn rows, and whether every one is complete. */
export interface Highlighted {
  readonly sides: ReadonlyMap<DiffHunk, Partial<Record<Side, HighlightedSide>>>;
  readonly complete: boolean;
}

function sideIndex(line: DiffLine, side: Side): number {
  return side === "old" ? line.oldIndex : line.newIndex;
}

/** The side whose code a unified row's line is highlighted from. */
export const sideOf = (line: DiffLine): Side => (line.op === "remove" ? "old" : "new");

interface Use {
  readonly line: DiffLine;
  readonly hunk: DiffHunk;
  readonly side: Side;
}

function usesOf(row: DiffRow): Use[] {
  if (row.kind === "line") return [{ line: row.line, hunk: row.hunk, side: sideOf(row.line) }];
  if (row.kind !== "pair") return [];
  const uses: Use[] = [];
  if (row.left !== null) uses.push({ line: row.left, hunk: row.hunk, side: "old" });
  if (row.right !== null) uses.push({ line: row.right, hunk: row.hunk, side: "new" });
  return uses;
}

interface Need {
  readonly hunk: DiffHunk;
  readonly side: Side;
  first: number;
  last: number;
}

/** The lines of each hunk side the rows use, as one window per side. */
function needsOf(rows: readonly DiffRow[]): Need[] {
  const needs: Need[] = [];
  for (const row of rows) {
    for (const { line, hunk, side } of usesOf(row)) {
      const index = sideIndex(line, side);
      const need = needs.find((entry) => entry.hunk === hunk && entry.side === side);
      if (need === undefined) {
        needs.push({ hunk, side, first: index, last: index });
      } else {
        need.first = Math.min(need.first, index);
        need.last = Math.max(need.last, index);
      }
    }
  }
  return needs;
}

/** Highlights, per hunk side, only the lines the drawn rows use. */
export function highlightRows(
  markup: MarkupProvider,
  rows: readonly DiffRow[],
  languages: ReadonlyMap<DiffHunk, string>,
  parseBudget: number,
): Highlighted {
  const sides = new Map<DiffHunk, Partial<Record<Side, HighlightedSide>>>();
  let complete = true;
  for (const need of needsOf(rows)) {
    const result = markup.highlight({
      language: languages.get(need.hunk) ?? "",
      code: need.side === "old" ? need.hunk.oldCode : need.hunk.newCode,
      firstLine: need.first,
      lineLimit: Math.min(need.last - need.first + 1, HIGHLIGHT_MAX_WINDOW_LINES),
      parseBudget,
    });
    complete &&= result.complete;
    const found = sides.get(need.hunk) ?? {};
    found[need.side] = { first: need.first, result };
    sides.set(need.hunk, found);
  }
  return { sides, complete };
}

/** The tokens of one line: highlighted when its window holds it, else plain text. */
export function tokensOf(
  highlighted: Highlighted,
  hunk: DiffHunk,
  line: DiffLine,
  side: Side,
): readonly HighlightToken[] {
  const entry = highlighted.sides.get(hunk)?.[side];
  const tokens = entry?.result.lines[sideIndex(line, side) - (entry?.first ?? 0)];
  return tokens === undefined || tokens.length === 0
    ? [{ text: line.text === "" ? " " : line.text, class: "plain" }]
    : tokens;
}
