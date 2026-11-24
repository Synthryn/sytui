import type { NativeGeometryPlacement, NativeGeometryRect } from "./native-geometry.ts";

function shiftRect(rect: NativeGeometryRect, columns: number, rows: number): NativeGeometryRect {
  return Object.freeze({
    column: rect.column + columns,
    row: rect.row + rows,
    width: rect.width,
    height: rect.height,
  });
}

const sameRect = (left: NativeGeometryRect, right: NativeGeometryRect): boolean =>
  left.column === right.column &&
  left.row === right.row &&
  left.width === right.width &&
  left.height === right.height;

/** `placement` moved whole: its border and content rectangles and its clipped one. */
export function shiftPlacement(
  placement: NativeGeometryPlacement,
  columns: number,
  rows: number,
): NativeGeometryPlacement {
  const { rect, contentRect, clippedRect } = placement;
  const moved = shiftRect(rect, columns, rows);
  // A leaf's content box is its border box and an unclipped one is its own clip: the records
  // are immutable, so one moved rectangle serves each box that equals another.
  return Object.freeze({
    ...placement,
    rect: moved,
    contentRect: sameRect(contentRect, rect) ? moved : shiftRect(contentRect, columns, rows),
    clippedRect:
      clippedRect === null
        ? null
        : sameRect(clippedRect, rect)
          ? moved
          : shiftRect(clippedRect, columns, rows),
  });
}
