import type { NativeGeometryPlacement, NativeGeometryRect } from "./native-geometry.ts";

function shiftRect(rect: NativeGeometryRect, columns: number, rows: number): NativeGeometryRect {
  return Object.freeze({
    column: rect.column + columns,
    row: rect.row + rows,
    width: rect.width,
    height: rect.height,
  });
}

/** `placement` moved whole: its border and content rectangles and its clipped one. */
export function shiftPlacement(
  placement: NativeGeometryPlacement,
  columns: number,
  rows: number,
): NativeGeometryPlacement {
  const { rect, contentRect, clippedRect } = placement;
  const moved = shiftRect(rect, columns, rows);
  // A leaf's content box is its border box: one moved rectangle serves both.
  const sameBox =
    contentRect.column === rect.column &&
    contentRect.row === rect.row &&
    contentRect.width === rect.width &&
    contentRect.height === rect.height;
  return Object.freeze({
    ...placement,
    rect: moved,
    contentRect: sameBox ? moved : shiftRect(contentRect, columns, rows),
    clippedRect: clippedRect === null ? null : shiftRect(clippedRect, columns, rows),
  });
}
