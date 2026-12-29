/** A rectangle in terminal cells. */
export interface PlacementRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export type PlacementSide = "top" | "bottom" | "left" | "right";
type PlacementAlign = "start" | "end" | "center";

const SIDES: readonly PlacementSide[] = ["top", "bottom", "left", "right"];
/** Splits a placement string; a malformed one throws, since the application authored it. */
export function parsePlacement(placement: string): {
  readonly side: PlacementSide;
  readonly align: PlacementAlign;
} {
  const [side, align, extra] = placement.split(" ");
  if (
    side === undefined ||
    !isSide(side) ||
    extra !== undefined ||
    (align !== undefined && align !== "start" && align !== "end")
  ) {
    throw new TypeError(
      `overlay placement ${JSON.stringify(placement)} must be top, bottom, left or right, optionally followed by start or end`,
    );
  }
  return { side, align: align ?? "center" };
}

function isSide(value: string): value is PlacementSide {
  return SIDES.some((side) => side === value);
}

/** The side of `trigger` the placed `overlay` lies on, or `fallback` when they overlap. */
export function placedSide(
  overlay: PlacementRect,
  trigger: PlacementRect,
  fallback: PlacementSide,
): PlacementSide {
  if (overlay.row >= trigger.row + trigger.height) return "bottom";
  if (overlay.row + overlay.height <= trigger.row) return "top";
  if (overlay.column >= trigger.column + trigger.width) return "right";
  if (overlay.column + overlay.width <= trigger.column) return "left";
  return fallback;
}
