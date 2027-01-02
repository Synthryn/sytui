import type { DirectRect } from "./public-instance.ts";

/** Where a pointer is: its cell, and where inside that when the terminal reports pixels. */
export interface PointerPoint {
  readonly column: number;
  readonly row: number;
  readonly columnFraction?: number;
  readonly rowFraction?: number;
}

/** What is shown at a place that takes the pointer. */
export interface PointerHit {
  readonly node: bigint;
  readonly layer: "chrome" | "content" | "modal" | "popover" | "system";
  readonly paintOrder: number;
}

/**
 * The border box of an element and a pointer in one measure: whole cells, or fractions of a cell
 * where layout is in pixels and the pointer is known to the pixel.
 */
export interface PointerPlace {
  readonly rect: DirectRect;
  readonly column: number;
  readonly row: number;
}

/** Whether the pointer is on the box. */
export function pointerInside({ rect, column, row }: PointerPlace): boolean {
  return (
    column >= rect.column &&
    column < rect.column + rect.width &&
    row >= rect.row &&
    row < rect.row + rect.height
  );
}

/** The place of a pointer event alone. */
export function pointOf({ column, row, columnFraction, rowFraction }: PointerPoint): PointerPoint {
  return columnFraction === undefined || rowFraction === undefined
    ? { column, row }
    : { column, row, columnFraction, rowFraction };
}
