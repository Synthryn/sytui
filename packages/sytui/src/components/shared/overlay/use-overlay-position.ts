import { useLayoutEffect, useState, type RefObject } from "react";
import type { DirectHandle, DirectRect } from "../../../react/index.ts";
import { parsePlacement, type PlacementSide } from "../../../overlay-placement.ts";
import type { LayoutEvent } from "../events.ts";
import { useLocale, type Direction } from "../i18n.ts";
import { useEvent } from "../utils.ts";

export interface UseOverlayPositionProps {
  /** The element the overlay is anchored to; it needs an `id`. */
  triggerRef: RefObject<DirectHandle | null>;
  /**
   * `bottom`, `top`, `left`, `right`, `start` or `end`, each optionally followed by `start` or `end`.
   * Logical sides follow the locale direction: `start` is `left` left to right and `right` right to left.
   */
  placement?: string | undefined;
  offset?: number | undefined;
  crossOffset?: number | undefined;
  shouldFlip?: boolean | undefined;
  containerPadding?: number | undefined;
}

/** What `useOverlayPosition` returns. */
export interface OverlayPosition {
  /** The side of the trigger the overlay is on: the requested one until the layout reports a flip. */
  placement: PlacementSide;
  /** False until the trigger is mounted and its `id` known (read after commit); render the overlay only once true. */
  isAnchored: boolean;
  /** Spread on the `overlay` element. */
  overlayProps: Record<string, unknown>;
  /** Put on the `overlay` element's `onLayoutChange` (chain your own after it): it reads where the host placed the overlay. */
  onLayoutChange: (event: LayoutEvent) => void;
  /**
   * Cells from the overlay's left edge (its top edge beside the trigger) to the cell facing the
   * trigger's centre, clamped to the overlay; null until the host placed the overlay.
   */
  arrowOffset: number | null;
}

/** Logical sides as [left to right, right to left]. */
const LOGICAL_SIDES: Readonly<Record<string, readonly [string, string]>> = {
  start: ["left", "right"],
  end: ["right", "left"],
};
const MIRRORED_ALIGN: Readonly<Record<string, string>> = { start: "end", end: "start" };

/** The physical placement string for `placement` in `direction`: logical sides become left/right, and `start`/`end` alignment mirrors above and below. */
export function resolvePlacement(placement: string, direction: Direction): string {
  const [side = "bottom", align] = placement.split(" ");
  const rtl = direction === "rtl";
  const physical = LOGICAL_SIDES[side]?.[rtl ? 1 : 0] ?? side;
  const vertical = physical === "top" || physical === "bottom";
  const aligned = rtl && vertical && align !== undefined ? (MIRRORED_ALIGN[align] ?? align) : align;
  return aligned === undefined ? physical : `${physical} ${aligned}`;
}

/** The side of `trigger` the placed `overlay` lies on, or `fallback` when they overlap. */
function sideOf(overlay: DirectRect, trigger: DirectRect, fallback: PlacementSide): PlacementSide {
  if (overlay.row >= trigger.row + trigger.height) return "bottom";
  if (overlay.row + overlay.height <= trigger.row) return "top";
  if (overlay.column >= trigger.column + trigger.width) return "right";
  if (overlay.column + overlay.width <= trigger.column) return "left";
  return fallback;
}

/**
 * Anchors an overlay to a trigger and reports where it ended up. The host places it (preferred side,
 * flip, shift, clamp); this hook turns the requested placement into the props the host reads, and
 * derives the resulting side and the arrow position from the trigger and overlay rectangles that
 * `onLayoutChange` reports after every placement.
 */
export function useOverlayPosition(props: UseOverlayPositionProps): OverlayPosition {
  const { triggerRef, offset, crossOffset, shouldFlip, containerPadding } = props;
  const { direction } = useLocale();
  const placement = resolvePlacement(props.placement ?? "bottom", direction);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [rects, setRects] = useState<{ overlay: DirectRect; trigger: DirectRect } | null>(null);
  // Runs after every commit on purpose: the trigger ref can point at another element at any time.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    if (trigger !== null && trigger.id === null) {
      throw new Error("an overlay's trigger needs an id to anchor to");
    }
    setAnchorId(trigger?.id ?? null);
  });
  const onLayoutChange = useEvent((event: LayoutEvent): void => {
    const trigger = triggerRef.current?.getRect() ?? null;
    if (trigger !== null) setRects({ overlay: event.rect, trigger });
  });
  const requested = parsePlacement(placement).side;
  const side = rects === null ? requested : sideOf(rects.overlay, rects.trigger, requested);
  let arrowOffset: number | null = null;
  if (rects !== null) {
    const beside = side === "left" || side === "right";
    const centre = beside
      ? rects.trigger.row + Math.floor(rects.trigger.height / 2) - rects.overlay.row
      : rects.trigger.column + Math.floor(rects.trigger.width / 2) - rects.overlay.column;
    const extent = beside ? rects.overlay.height : rects.overlay.width;
    // Off the corners of the border, where the glyph would replace a corner piece.
    const lowest = Math.min(1, extent - 1);
    arrowOffset = Math.max(lowest, Math.min(centre, Math.max(lowest, extent - 2)));
  }
  return {
    placement: side,
    isAnchored: anchorId !== null,
    overlayProps: { anchorId, placement, offset, crossOffset, shouldFlip, containerPadding },
    onLayoutChange,
    arrowOffset,
  };
}
