import { unreachable } from "./runtime/unreachable.ts";

/** A rectangle in terminal cells. */
export interface PlacementRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export type PlacementSide = "top" | "bottom" | "left" | "right";
export type PlacementAlign = "start" | "end" | "center";

export interface OverlayPlacementInput {
  /** The anchor's border box. */
  readonly trigger: PlacementRect;
  /** The overlay's natural size. */
  readonly size: { readonly width: number; readonly height: number };
  readonly viewport: { readonly columns: number; readonly rows: number };
  /** `bottom`, `top`, `left` or `right`, each optionally followed by ` start` or ` end`; bare centres on the anchor. */
  readonly placement?: string | undefined;
  /** Cells between the anchor and the overlay along the placement axis. */
  readonly offset?: number | undefined;
  /** Cells the overlay moves along the cross axis. */
  readonly crossOffset?: number | undefined;
  /** Whether the opposite side is used when the preferred one overflows. Default true. */
  readonly shouldFlip?: boolean | undefined;
  /** Cells kept free at each viewport edge. Default 0. */
  readonly containerPadding?: number | undefined;
}

export interface OverlayPlacement {
  readonly x: number;
  readonly y: number;
  /** The placement used after flipping, in the same notation as the input. */
  readonly placement: string;
}

const SIDES: readonly PlacementSide[] = ["top", "bottom", "left", "right"];
const OPPOSITE: Readonly<Record<PlacementSide, PlacementSide>> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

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

function vertical(side: PlacementSide): boolean {
  return side === "top" || side === "bottom";
}

/** The room a side leaves for an overlay: between the anchor (and offset) and the padded viewport edge. */
function room(
  side: PlacementSide,
  trigger: PlacementRect,
  viewport: OverlayPlacementInput["viewport"],
  offset: number,
  padding: number,
): number {
  switch (side) {
    case "bottom":
      return viewport.rows - padding - (trigger.row + trigger.height + offset);
    case "top":
      return trigger.row - offset - padding;
    case "right":
      return viewport.columns - padding - (trigger.column + trigger.width + offset);
    case "left":
      return trigger.column - offset - padding;
    default:
      return unreachable(side);
  }
}

function mainOrigin(
  side: PlacementSide,
  trigger: PlacementRect,
  size: OverlayPlacementInput["size"],
  offset: number,
): number {
  switch (side) {
    case "bottom":
      return trigger.row + trigger.height + offset;
    case "top":
      return trigger.row - size.height - offset;
    case "right":
      return trigger.column + trigger.width + offset;
    case "left":
      return trigger.column - size.width - offset;
    default:
      return unreachable(side);
  }
}

function crossOrigin(
  align: PlacementAlign,
  triggerStart: number,
  triggerSize: number,
  size: number,
): number {
  if (align === "start") return triggerStart;
  if (align === "end") return triggerStart + triggerSize - size;
  return triggerStart + Math.floor((triggerSize - size) / 2);
}

/** Keeps `[origin, origin + size)` inside `[padding, limit - padding)`, preferring the start edge when it cannot fit. */
function keepInside(origin: number, size: number, limit: number, padding: number): number {
  const maximum = limit - padding - size;
  return Math.max(padding, Math.min(origin, maximum));
}

/**
 * Where an overlay of `size` goes next to `trigger`, in cells. The preferred side is used unless it
 * overflows and the opposite side leaves more room (`shouldFlip`); the cross axis then shifts to
 * stay inside the viewport, and an overlay larger than the room clamps to the start edge.
 */
export function placeOverlay(input: OverlayPlacementInput): OverlayPlacement {
  const { trigger, size, viewport } = input;
  const offset = input.offset ?? 0;
  const padding = input.containerPadding ?? 0;
  const parsed = parsePlacement(input.placement ?? "bottom");
  let side = parsed.side;
  if (input.shouldFlip !== false) {
    const wanted = vertical(side) ? size.height : size.width;
    const opposite = OPPOSITE[side];
    const preferredRoom = room(side, trigger, viewport, offset, padding);
    if (
      wanted > preferredRoom &&
      room(opposite, trigger, viewport, offset, padding) > preferredRoom
    ) {
      side = opposite;
    }
  }
  const alongRows = vertical(side);
  const main = mainOrigin(side, trigger, size, offset);
  const cross =
    crossOrigin(
      parsed.align,
      alongRows ? trigger.column : trigger.row,
      alongRows ? trigger.width : trigger.height,
      alongRows ? size.width : size.height,
    ) + (input.crossOffset ?? 0);
  const x = alongRows
    ? keepInside(cross, size.width, viewport.columns, padding)
    : keepInside(main, size.width, viewport.columns, padding);
  const y = alongRows
    ? keepInside(main, size.height, viewport.rows, padding)
    : keepInside(cross, size.height, viewport.rows, padding);
  return {
    x,
    y,
    placement: parsed.align === "center" ? side : `${side} ${parsed.align}`,
  };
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

/**
 * The border cell of a placed `overlay` that faces the centre of `trigger`, kept off the corners of
 * the border where a glyph would replace a corner piece.
 */
export function arrowCell(
  overlay: PlacementRect,
  trigger: PlacementRect,
  side: PlacementSide,
): { readonly column: number; readonly row: number } {
  const beside = side === "left" || side === "right";
  const centre = beside
    ? trigger.row + Math.floor(trigger.height / 2) - overlay.row
    : trigger.column + Math.floor(trigger.width / 2) - overlay.column;
  const extent = beside ? overlay.height : overlay.width;
  const lowest = Math.min(1, extent - 1);
  const along = Math.max(lowest, Math.min(centre, Math.max(lowest, extent - 2)));
  if (beside) {
    return {
      column: side === "right" ? overlay.column : overlay.column + overlay.width - 1,
      row: overlay.row + along,
    };
  }
  return {
    column: overlay.column + along,
    row: side === "bottom" ? overlay.row : overlay.row + overlay.height - 1,
  };
}
