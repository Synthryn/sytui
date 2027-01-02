import type { RefObject } from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { VirtualFeedAlign } from "./types.ts";
import type { FeedWindow } from "./window.ts";

export interface Pending {
  readonly kind: "tail" | "index";
  readonly index: number;
  readonly align: VirtualFeedAlign;
  /** How far into the item, as a share of its height, the target lies past its aligned edge. */
  readonly into?: number;
}

/** Passes after a jump in which it is re-aimed while the window grows to hold its target. */
const JUMP_VERIFY_PASSES = 8;

export const TAIL: Pending = { kind: "tail", index: 0, align: "end" };

/** A jump whose scroll has been asked for and that no frame has confirmed yet. */
export interface Check {
  readonly target: Pending;
  /** Passes an index jump has left. A tail jump has no limit: its items are measured when they are. */
  passes: number;
  /** What the last frame showed when a tail jump asked: a move away from there is the reader's. */
  at: Geometry;
}

export interface Placed {
  readonly top: number;
  readonly height: number;
}

function targetOffset(
  align: VirtualFeedAlign,
  offset: number,
  viewport: number,
  placed: Placed,
): number {
  const { top, height } = placed;
  if (align === "start") return offset + top;
  if (align === "end") return offset + top + height - viewport;
  if (align === "center") return offset + top - Math.floor((viewport - height) / 2);
  if (top < 0) return offset + top;
  return top + height > viewport ? offset + top + height - viewport : offset;
}

/** The offset that shows the target as asked; below 0 when that takes items above the mounted ones. */
const aim = (target: Pending, offset: number, viewport: number, placed: Placed): number =>
  targetOffset(target.align, offset, viewport, placed) +
  Math.round((target.into ?? 0) * placed.height);

export interface Geometry {
  readonly viewport: number;
  readonly offset: number;
  readonly extent: number;
}

/**
 * Scrolls to the end unless already there: a request lands on the next frame as given, so asking
 * for the current offset would pin it even if that frame shrinks the viewport. Returns the geometry
 * with the requested offset, so the next pass can tell whether the frame moved it.
 */
export function scrollToTail(handle: DirectHandle, view: Geometry): Geometry {
  const end = Math.max(0, view.extent - view.viewport);
  if (end !== view.offset) handle.scrollTo(end);
  return { ...view, offset: end };
}

/**
 * Asks for the end of the frame again until a frame shows it with every mounted item measured: items
 * measured late, over any number of frames, move the end past what was asked. Returns whether it
 * asked, so that this frame plans nothing. The offset going back while neither the content nor the
 * viewport changed is the reader's doing and ends the jump.
 */
function approachTail(
  verifying: RefObject<Check | null>,
  check: Check,
  handle: DirectHandle,
  view: Geometry,
  measured: boolean,
): boolean {
  const { offset, extent, viewport } = view;
  const { at } = check;
  if (offset < at.offset && extent === at.extent && viewport === at.viewport) {
    verifying.current = null;
    return false;
  }
  const end = Math.max(0, extent - viewport);
  if (offset >= end) {
    if (measured) verifying.current = null;
    return false;
  }
  check.at = view;
  handle.scrollTo(end);
  return true;
}

/**
 * The host clamps a jump to the mounted content, so a target near the window's edge lands short
 * until the window grows. Re-aims at the target from its placement while the window settles; only
 * the ends of the list, not those of the window, may keep the target from where it was asked.
 */
export function reaim(
  verifying: RefObject<Check | null>,
  handle: DirectHandle | null,
  window: FeedWindow,
  view: Geometry,
  placement: (index: number, containerRow: number) => Placed | null,
  count: number,
  measured: boolean,
): boolean {
  const check = verifying.current;
  if (check === null || handle === null) return false;
  if (check.target.kind === "tail")
    return approachTail(verifying, check, handle, view, measured && window.end >= count);
  const { offset, viewport, extent } = view;
  const { index } = check.target;
  const placed = placement(index, handle.getRect()?.row ?? 0);
  if (placed === null || index < window.start || index >= window.end || --check.passes < 0) {
    verifying.current = null;
    return false;
  }
  const wanted = aim(check.target, offset, viewport, placed);
  const end = Math.max(0, extent - viewport);
  const short = (wanted < 0 && window.start > 0) || (wanted > end && window.end < count);
  const nearest = Math.max(0, Math.min(wanted, end));
  if (nearest === offset && !short) verifying.current = null;
  else if (wanted !== offset) handle.scrollTo(Math.max(0, wanted));
  return false;
}

/**
 * Whether the frame laid out every item of the window. A frame that predates the window lacks some,
 * and its rect for a jump target would aim the jump where the item no longer sits.
 */
function laidOut(
  window: { start: number; end: number },
  placed: (index: number) => boolean,
): boolean {
  for (let index = window.start; index < window.end; index += 1) if (!placed(index)) return false;
  return true;
}

interface Settle {
  readonly pendingRef: RefObject<Pending | null>;
  readonly verifyingRef: RefObject<Check | null>;
  readonly lastRef: RefObject<Geometry>;
  readonly handle: DirectHandle | null;
  readonly window: FeedWindow;
  readonly count: number;
  /** A window change is on its way. */
  readonly awaiting: boolean;
  readonly atTail: boolean;
  readonly placement: (index: number, containerRow: number) => Placed | null;
}

/** Scrolls when the target is laid out; returns whether the pending jump is done. */
export function settleJump(jump: Settle): boolean {
  const { pendingRef, verifyingRef, lastRef, handle, window, count, placement } = jump;
  const wanted = pendingRef.current;
  if (wanted === null || handle === null) return true;
  if (wanted.kind === "tail") {
    if (window.end < count || jump.awaiting) return false;
    const at = lastRef.current;
    lastRef.current = scrollToTail(handle, at);
    // Already there and nothing asked: following the tail keeps it from here.
    const arrived = jump.atTail && lastRef.current.offset === at.offset;
    verifyingRef.current = arrived ? null : { target: wanted, passes: 0, at };
    return true;
  }
  const containerRow = handle.getRect()?.row ?? 0;
  if (!laidOut(window, (index) => placement(index, containerRow) !== null)) return false;
  const { index } = wanted;
  const placed = placement(index, containerRow);
  if (placed === null || index < window.start || index >= window.end) return false;
  const { viewport, offset } = lastRef.current;
  handle.scrollTo(Math.max(0, aim(wanted, offset, viewport, placed)));
  verifyingRef.current = { target: wanted, passes: JUMP_VERIFY_PASSES, at: lastRef.current };
  return true;
}
