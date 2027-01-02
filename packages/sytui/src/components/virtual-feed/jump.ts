import type { Key } from "react-stately";
import type { VirtualFeedAlign } from "./types.ts";
import type { FeedWindow } from "./window.ts";

/*
 * How a jump works.
 *
 * - Who moved the offset is never guessed from where it stands: the host announces every scroll as
 *   it is asked for, and the engine names the containers it moved to show the focus. The feed marks
 *   its own requests, so any other announcement ends the jump.
 * - A jump is one object with one phase: its items are being mounted, it was asked for, or the end
 *   it reached is held. No jump is null.
 * - The end is asked for as the end and not as a row, so the engine takes it from the frame that
 *   shows it. With `followTail` the engine keeps to it from there, in the same frame as any growth,
 *   and the jump is over.
 * - Without `followTail` a jump to the end is one to the item that was newest in the tick it was
 *   asked in. That item's end is asked for again each time a layout moves it, until it has stood
 *   still for `SETTLED_MS`, or `HELD_MS` after it was first shown, a new width in between or not.
 * - Only layouts run a jump on: without them there is no request, no frame and no timer.
 */

/** Where a jump goes: the end of the feed whatever is newest there, or an item. */
export type Target =
  | { readonly kind: "tail" }
  | {
      readonly kind: "item";
      readonly index: number;
      /** Finds the item again when a page prepended meanwhile has moved it. */
      readonly key: Key | undefined;
      readonly align: VirtualFeedAlign;
      /** How far into the item, as a share of its height, the target lies past its aligned edge. */
      readonly into?: number;
    };

export interface Jump {
  target: Target;
  phase: "mount" | "asked" | "held";
  /** It is for the end of a feed that does not follow it. */
  readonly holds: boolean;
  /** What had the focus when the jump was asked for: showing that is not a later move. */
  readonly focused: object | undefined;
  /** Passes left to aim at an item while the window grows around it. */
  passes: number;
  /** When a held end was first shown, null before; and when it last moved. */
  shownAt: number | null;
  movedAt: number;
}

/** Passes after a jump to an item in which it is aimed again while the window grows to hold it. */
const AIMED_PASSES = 8;
/** An end that has not moved for this long has its items measured. */
const SETTLED_MS = 1000;
/** The longest an end is held, for a reply that never stops growing. */
const HELD_MS = 3000;

export const newJump = (target: Target, holds: boolean, focused: object | undefined): Jump => ({
  target,
  phase: "mount",
  holds,
  focused,
  passes: AIMED_PASSES,
  shownAt: null,
  movedAt: 0,
});

/** `jump` from its start, after a new width moved what it was at. Its time to hold an end runs on. */
export const resumed = (jump: Jump): Jump => ({
  ...newJump(jump.target, jump.holds, jump.focused),
  shownAt: jump.shownAt,
});

export interface Placed {
  readonly top: number;
  readonly height: number;
}

interface Geometry {
  readonly viewport: number;
  readonly offset: number;
  readonly extent: number;
}

/** What the last accepted frame and the window of the last render say. */
export interface Scene {
  readonly view: Geometry;
  readonly window: FeedWindow;
  /** Items in the feed. */
  readonly count: number;
  readonly keyOf: (index: number) => Key | undefined;
  readonly placed: (index: number) => Placed | null;
  /** Scrolls the feed on its own behalf; `Infinity` is its end. */
  readonly scrollTo: (row: number) => void;
  readonly now: () => number;
}

/**
 * What a pass does after the jump ran on: `done` has no jump left, `settled` goes on planning the
 * window around it, and `moving` leaves that to the frame that shows what was asked for.
 */
export type Step = "done" | "settled" | "moving";

function targetOffset(
  align: VirtualFeedAlign,
  { offset, viewport }: Geometry,
  { top, height }: Placed,
): number {
  if (align === "start") return offset + top;
  if (align === "end") return offset + top + height - viewport;
  if (align === "center") return offset + top - Math.floor((viewport - height) / 2);
  if (top < 0) return offset + top;
  return top + height > viewport ? offset + top + height - viewport : offset;
}

/** The index of the target among the items there are now; -1 when it is gone. */
export function locate(jump: Jump, { count, keyOf }: Scene): number {
  const { target } = jump;
  if (target.kind === "tail") return count - 1;
  const { index, key } = target;
  if (key === undefined || (index < count && keyOf(index) === key)) return index;
  for (let at = 0; at < count; at += 1) {
    if (keyOf(at) !== key) continue;
    jump.target = { ...target, index: at };
    return at;
  }
  return -1;
}

/** Whether the window of the last render has the items the jump needs. */
export const isMounted = (index: number, { window, count }: Scene): boolean =>
  index === count - 1 ? window.end >= count : index >= window.start && index < window.end;

/**
 * Whether the frame laid out every item of the window. A frame that predates the window lacks some,
 * and its rect for a jump target would aim the jump where the item no longer sits.
 */
function isLaidOut({ window, placed }: Scene): boolean {
  for (let index = window.start; index < window.end; index += 1)
    if (placed(index) === null) return false;
  return true;
}

/** The row to ask for so that the target stands where the jump wants it; null while it has no place. */
function wantedRow(target: Target, index: number, scene: Scene): number | null {
  if (target.kind === "tail" || (target.align === "end" && index === scene.count - 1))
    return Number.POSITIVE_INFINITY;
  const placed = scene.placed(index);
  if (placed === null) return null;
  const into = Math.round((target.into ?? 0) * placed.height);
  return targetOffset(target.align, scene.view, placed) + into;
}

const ask = (scene: Scene, row: number): void => scene.scrollTo(Math.max(0, row));

/** Whether the last frame stands at `row`, or as near to it as what is mounted lets it come. */
const standsAt = (row: number, { offset, viewport, extent }: Geometry): boolean =>
  offset === Math.max(0, Math.min(row, extent - viewport));

/** Asks for the target once what it needs is there. The end needs no frame, only the render. */
function begin(jump: Jump, index: number, scene: Scene): Step {
  if (!isMounted(index, scene)) return "moving";
  const row = wantedRow(jump.target, index, scene);
  const laidOut = isLaidOut(scene);
  if (row === null || (row !== Number.POSITIVE_INFINITY && !laidOut)) return "moving";
  ask(scene, row);
  jump.phase = "asked";
  if (!laidOut || !standsAt(row, scene.view)) return "moving";
  // No frame tells of a place the feed stands at already. An offset asked for an item holds for
  // what is mounted now, so only a target out of reach mounts more in this pass.
  const step = approach(jump, index, scene);
  return step === "done" && row !== Number.POSITIVE_INFINITY ? "moving" : step;
}

/** Asks for the end again until a frame shows it, and holds it if the feed does not follow it. */
function approachEnd(jump: Jump, index: number, scene: Scene): Step {
  const { view, window, count, now } = scene;
  const row = wantedRow(jump.target, index, scene);
  if (row === null) return "moving";
  const mounted = row !== Number.POSITIVE_INFINITY || window.end >= count;
  const at = now();
  if (mounted && standsAt(row, view)) {
    if (!jump.holds) return "done";
    if (jump.phase === "held") return at - jump.movedAt > SETTLED_MS ? "done" : "settled";
    jump.phase = "held";
    jump.shownAt ??= at;
    jump.movedAt = at;
    return "settled";
  }
  const settled = jump.phase === "held" && at - jump.movedAt > SETTLED_MS;
  if (settled || (jump.shownAt !== null && at - jump.shownAt > HELD_MS)) return "done";
  jump.movedAt = at;
  ask(scene, row);
  return "moving";
}

/**
 * The host clamps a jump to the mounted content, so a target near the window's edge lands short
 * until the window grows. Aims at it again from its placement while the window settles; only the
 * ends of the list, not those of the window, may keep the target from where it was asked.
 */
function approachItem(jump: Jump, index: number, scene: Scene): Step {
  const { view, window, count } = scene;
  const row = wantedRow(jump.target, index, scene);
  jump.passes -= 1;
  if (row === null || !isMounted(index, scene) || jump.passes < 0) return "done";
  const end = Math.max(0, view.extent - view.viewport);
  const near = standsAt(row, view);
  const short = (row < 0 && window.start > 0) || (row > end && window.end < count);
  if (near && !short) return "done";
  ask(scene, row);
  // As near as the mounted items let it come, only more of them help. A frame farther off may be
  // older than the jump: a window planned around it would drop the target.
  return near ? "settled" : "moving";
}

const approach = (jump: Jump, index: number, scene: Scene): Step =>
  jump.target.kind === "tail" || jump.holds
    ? approachEnd(jump, index, scene)
    : approachItem(jump, index, scene);

/** Runs the jump on from what the last frame and the last render show. */
export function advance(jump: Jump, scene: Scene): Step {
  const index = locate(jump, scene);
  if (index < 0) return "done";
  if (jump.holds && jump.target.kind === "tail")
    jump.target = { kind: "item", index, key: scene.keyOf(index), align: "end" };
  return jump.phase === "mount" ? begin(jump, index, scene) : approach(jump, index, scene);
}
