import type { Key, Selection } from "react-stately";
import type { Mounted } from "./support.ts";

/** The zero-based line of the frame showing `text` (-1 when none does). */
export function lineOf(view: Mounted, text: string): number {
  return view
    .frame()
    .split("\n")
    .findIndex((line) => line.includes(text));
}

/** The cell of the first `glyph` on the frame line that shows `text`, after `text` when `afterText`. */
export function cellOf(
  view: Mounted,
  text: string,
  glyph: string,
  afterText = false,
): { row: number; column: number } {
  const row = lineOf(view, text);
  const line = view.frame().split("\n")[row] ?? "";
  return { row, column: line.indexOf(glyph, afterText ? line.indexOf(text) : 0) };
}

/** The keys of a selection (`"all"` stays as it is). */
export function keysOf(selection: Selection): Key[] | "all" {
  return selection === "all" ? "all" : [...selection];
}
