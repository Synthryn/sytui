import type { Box } from "./layout-support.ts";
import type { Mounted } from "./support.ts";

/** The value, or a failure naming what was missing. */
export function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} is missing`);
  return value;
}

/** The row and column of the first occurrence of `text` in the frame. */
export function find(view: Mounted, text: string): { row: number; column: number } {
  const lines = view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  return { row: must(row < 0 ? undefined : row, text), column: lines[row]?.indexOf(text) ?? 0 };
}

/** How far `row` is from the middle of `box`; a box of an even height has two middle rows, so 0.5 is centred. */
export const offCentre = (row: number, box: Box): number =>
  Math.abs(row - (box.row + (box.height - 1) / 2));

/** The box whose columns hold `column`. */
export function boxAround(boxes: readonly Box[], column: number): Box {
  return must(
    boxes.find((box) => box.column <= column && column < box.column + box.width),
    `a box around column ${String(column)}`,
  );
}
