import * as React from "react";
import { useLayoutEffect, useState, type RefObject } from "react";
import type { DirectHandle, DirectRect } from "../../../react/index.ts";
import { parsePlacement, placedSide, type PlacementSide } from "../../../overlay-placement.ts";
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

export interface OverlayPosition {
  /** The side of the trigger the overlay is on: the requested one until the layout reports a flip. */
  placement: PlacementSide;
  /** False until the trigger is mounted and its `id` known (read after commit); render the overlay only once true. */
  isAnchored: boolean;
  overlayProps: Record<string, unknown>;
  /** The most rows the overlay has on the side it can take, as a CSS length; absent until anchored. */
  maxHeight: string | undefined;
  /** Put on the `overlay` element: it reads where the host placed it. */
  onLayoutChange: (event: LayoutEvent) => void;
}

/** Logical sides as [left to right, right to left]. */
const LOGICAL_SIDES: Readonly<Record<string, readonly [string, string]>> = {
  start: ["left", "right"],
  end: ["right", "left"],
};
const MIRRORED_ALIGN: Readonly<Record<string, string>> = { start: "end", end: "start" };

/** Logical sides become left/right; in right-to-left, `start`/`end` alignment also mirrors above and below. */
export function resolvePlacement(placement: string, direction: Direction): string {
  const [side = "bottom", align] = placement.split(" ");
  const rtl = direction === "rtl";
  const physical = LOGICAL_SIDES[side]?.[rtl ? 1 : 0] ?? side;
  const vertical = physical === "top" || physical === "bottom";
  const aligned = rtl && vertical && align !== undefined ? (MIRRORED_ALIGN[align] ?? align) : align;
  return aligned === undefined ? physical : `${physical} ${aligned}`;
}

/** Fewer rows than this would hide the overlay rather than fit it; the host clamps it on screen. */
const LEAST_ROWS = 3;

/**
 * The rows free above or below the trigger (the larger of the two when the overlay may flip), or
 * the window's height beside it. `vh` keeps it right across resizes without reading the size.
 */
function roomRows(
  side: PlacementSide,
  trigger: { row: number; height: number },
  offset: number,
  padding: number,
  flips: boolean,
): string {
  if (side === "left" || side === "right") return `calc(100vh - ${String(2 * padding)}lh)`;
  const used = trigger.row + trigger.height + offset + padding;
  const below = `calc(100vh - ${String(used)}lh)`;
  const above = `${String(Math.max(LEAST_ROWS, trigger.row - offset - padding))}lh`;
  if (flips) return `max(${below}, ${above})`;
  return side === "bottom" ? `max(${below}, ${String(LEAST_ROWS)}lh)` : above;
}

/**
 * The host places the overlay; a flip is derived from the rects `onLayoutChange` reports.
 * An `OverlayArrow` is placed by the overlay plan, not from them.
 */
export function useOverlayPosition(props: UseOverlayPositionProps): OverlayPosition {
  const { triggerRef, offset, crossOffset, shouldFlip, containerPadding } = props;
  const { direction } = useLocale();
  const placement = resolvePlacement(props.placement ?? "bottom", direction);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [span, setSpan] = useState<{ row: number; height: number } | null>(null);
  const [rects, setRects] = useState<{ overlay: DirectRect; trigger: DirectRect } | null>(null);
  // Runs after every commit on purpose: the trigger ref can point at another element at any time.
  const syncAnchor = React.useEffectEvent(() => {
    const trigger = triggerRef.current;
    if (trigger !== null && trigger.id === null) {
      throw new Error("an overlay's trigger needs an id to anchor to");
    }
    setAnchorId(trigger?.id ?? null);
    const rect = trigger?.getRect() ?? null;
    if (rect !== null && (rect.row !== span?.row || rect.height !== span.height)) {
      setSpan({ row: rect.row, height: rect.height });
    }
  });
  useLayoutEffect(() => syncAnchor());
  const onLayoutChange = useEvent((event: LayoutEvent): void => {
    const trigger = triggerRef.current?.getRect() ?? null;
    if (trigger !== null) setRects({ overlay: event.rect, trigger });
  });
  const requested = parsePlacement(placement).side;
  const side = rects === null ? requested : placedSide(rects.overlay, rects.trigger, requested);
  return {
    placement: side,
    isAnchored: anchorId !== null,
    maxHeight:
      span === null
        ? undefined
        : roomRows(requested, span, offset ?? 0, containerPadding ?? 0, shouldFlip !== false),
    overlayProps: { anchorId, placement, offset, crossOffset, shouldFlip, containerPadding },
    onLayoutChange,
  };
}
