import { useLayoutEffect, useState, type RefObject, useEffectEvent } from "react";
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

/**
 * Anchors an overlay to a trigger and reports where it ended up. The host places it (preferred side,
 * flip, shift, clamp); this hook turns the requested placement into the props the host reads, and
 * derives the resulting side (a flip) from the trigger and overlay rectangles that `onLayoutChange`
 * reports after every placement; an `OverlayArrow` is placed by the overlay plan, not from them.
 */
export function useOverlayPosition(props: UseOverlayPositionProps): OverlayPosition {
  const { triggerRef, offset, crossOffset, shouldFlip, containerPadding } = props;
  const { direction } = useLocale();
  const placement = resolvePlacement(props.placement ?? "bottom", direction);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [rects, setRects] = useState<{ overlay: DirectRect; trigger: DirectRect } | null>(null);
  // Runs after every commit on purpose: the trigger ref can point at another element at any time.
  const syncAnchor = useEffectEvent(() => {
    const trigger = triggerRef.current;
    if (trigger !== null && trigger.id === null) {
      throw new Error("an overlay's trigger needs an id to anchor to");
    }
    setAnchorId(trigger?.id ?? null);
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
    overlayProps: { anchorId, placement, offset, crossOffset, shouldFlip, containerPadding },
    onLayoutChange,
  };
}
