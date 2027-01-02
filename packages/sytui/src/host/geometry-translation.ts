import { OPEN_SIZE, OPEN_START, type StoredClip, type StoredPlacement } from "./geometry-frames.ts";
import type { NativeGeometryRect } from "./native-geometry-model.ts";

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

/** `clip` moved, where it ends: an axis it leaves open has no place to move from. */
function shiftClip(clip: StoredClip, columns: number, rows: number): StoredClip {
  if (clip === null || clip === "everywhere") return clip;
  const columnsOpen = clip.column === OPEN_START && clip.width === OPEN_SIZE;
  const rowsOpen = clip.row === OPEN_START && clip.height === OPEN_SIZE;
  return shiftRect(clip, columnsOpen ? 0 : columns, rowsOpen ? 0 : rows);
}

/** `placement` moved whole inside its frame, in units: its two boxes and what clips it there. */
export function shiftStored(
  placement: StoredPlacement,
  columns: number,
  rows: number,
): StoredPlacement {
  const { rect, contentRect } = placement;
  const moved = shiftRect(rect, columns, rows);
  return Object.freeze({
    ...placement,
    rect: moved,
    // A leaf's content box is its border box; the records are immutable, so one serves both.
    contentRect: sameRect(contentRect, rect) ? moved : shiftRect(contentRect, columns, rows),
    localClip: shiftClip(placement.localClip, columns, rows),
  });
}
