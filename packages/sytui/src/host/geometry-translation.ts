import type { NativeGeometryPlacement, NativeGeometryRect } from "./native-geometry-model.ts";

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
  // Written field by field: a spread of this many fields is several times slower, and a wrap
  // moves every placement of the tree.
  const shifted: {
    -readonly [Field in keyof NativeGeometryPlacement]: NativeGeometryPlacement[Field];
  } = {
    node: placement.node,
    generation: placement.generation,
    owner: placement.owner,
    nativeNode: placement.nativeNode,
    nativeOwner: placement.nativeOwner,
    rect: moved,
    contentRect: sameRect(contentRect, rect) ? moved : shiftRect(contentRect, columns, rows),
    clippedRect:
      clippedRect === null
        ? null
        : sameRect(clippedRect, rect)
          ? moved
          : shiftRect(clippedRect, columns, rows),
    scrollExtent: placement.scrollExtent,
    scrollOffset: placement.scrollOffset,
    visible: placement.visible,
    isOverlay: placement.isOverlay,
    zIndex: placement.zIndex,
    sourceOrder: placement.sourceOrder,
  };
  if (placement.backdrop !== undefined) shifted.backdrop = placement.backdrop;
  if (placement.modalScope !== undefined) shifted.modalScope = placement.modalScope;
  if (placement.visibleChildAnchor !== undefined) {
    shifted.visibleChildAnchor = placement.visibleChildAnchor;
  }
  if (placement.scrollMargin !== undefined) shifted.scrollMargin = placement.scrollMargin;
  if (placement.scrollPadding !== undefined) shifted.scrollPadding = placement.scrollPadding;
  if (placement.scrollLocked !== undefined) shifted.scrollLocked = placement.scrollLocked;
  if (placement.pixelBox !== undefined) shifted.pixelBox = placement.pixelBox;
  return Object.freeze(shifted);
}
