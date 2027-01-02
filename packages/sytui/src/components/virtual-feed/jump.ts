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
  /** The offset a tail jump last asked for, and how many items there were then. */
  asked: number;
  count: number;
  /** The jump found its end on screen and asked for nothing, so no frame of its own will follow. */
  readonly idle: boolean;
}

/** The feed's own requests; any other scroll of the feed ends a jump. */
export type Scroller = Pick<DirectHandle, "getRect" | "scrollTo">;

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
 * for the current offset would pin it even if that frame shrinks the viewport. A jump asks all the
 * same: it replaces a scroll asked for before it that no frame shows yet. Returns the geometry
 * with the requested offset, so the next pass can tell whether the frame moved it.
 */
export function scrollToTail(handle: Scroller, view: Geometry, always = false): Geometry {
  const end = Math.max(0, view.extent - view.viewport);
  if (always || end !== view.offset) handle.scrollTo(end);
  return { ...view, offset: end };
}

/**
 * Asks for the end of the frame again until a frame shows it with every mounted item measured: items
 * measured late, over any number of frames, move the end past what was asked. A feed that does not
 * follow its tail is done at the end it asked for, unless items arrived since. Returns whether it
 * asked, so that this frame plans nothing.
 */
function approachTail(
  verifying: RefObject<Check | null>,
  check: Check,
  handle: Scroller,
  { offset, extent, viewport }: Geometry,
  measured: boolean,
  count: number,
  followTail: boolean,
): boolean {
  const end = Math.max(0, extent - viewport);
  const reached = !followTail && count === check.count && offset >= check.asked;
  if (reached || offset >= end) {
    if (measured) verifying.current = null;
    if (offset >= end || measured) return false;
  }
  check.asked = end;
  check.count = count;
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
  handle: Scroller | null,
  window: FeedWindow,
  view: Geometry,
  placement: (index: number, containerRow: number) => Placed | null,
  count: number,
  measured: boolean,
  followTail: boolean,
): boolean {
  const check = verifying.current;
  if (check === null || handle === null) return false;
  if (check.target.kind === "tail") {
    const complete = measured && window.end >= count;
    return approachTail(verifying, check, handle, view, complete, count, followTail);
  }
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
  readonly handle: Scroller | null;
  readonly window: FeedWindow;
  readonly count: number;
  /** A window change is on its way. */
  readonly awaiting: boolean;
  /** The caller has just jumped. */
  readonly jumped: boolean;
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
    lastRef.current = scrollToTail(handle, at, jump.jumped);
    const asked = lastRef.current.offset;
    const idle = asked === at.offset;
    verifyingRef.current = { target: wanted, passes: 0, asked, count, idle };
    return true;
  }
  const containerRow = handle.getRect()?.row ?? 0;
  if (!laidOut(window, (index) => placement(index, containerRow) !== null)) return false;
  const { index } = wanted;
  const placed = placement(index, containerRow);
  if (placed === null || index < window.start || index >= window.end) return false;
  const { viewport, offset } = lastRef.current;
  handle.scrollTo(Math.max(0, aim(wanted, offset, viewport, placed)));
  const check = { target: wanted, passes: JUMP_VERIFY_PASSES, asked: 0, count, idle: false };
  verifyingRef.current = check;
  return true;
}
