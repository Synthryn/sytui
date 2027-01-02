import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Dispatch,
  type Ref,
  type RefObject,
  type SetStateAction,
} from "react";
import type { Key } from "react-stately";
import { startTimer } from "../../runtime/timers.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  focusHostOf,
  instanceOfHandle,
  isPointerOver,
} from "../../react/direct/public-instance.ts";
import type { LayoutEvent } from "../shared/events.ts";
import { useEvent } from "../shared/utils.ts";
import type { VirtualFeedAlign, VirtualFeedHandle, VirtualFeedProps } from "./types.ts";
import { edgeWindow, planWindow, windowAround, windowOf, type FeedWindow } from "./window.ts";

interface Pending {
  readonly kind: "tail" | "index";
  readonly index: number;
  readonly align: VirtualFeedAlign;
  /** How far into the item, as a share of its height, the target lies past its aligned edge. */
  readonly into?: number;
  /** The end of what was the newest item: the jump means the tail, so items that arrive move it. */
  readonly tail?: boolean;
}

const SCROLL_KEYS: ReadonlySet<string> = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown"]);

/** The item a jump aims at now that the feed holds `count` items. */
const aimedIndex = (target: Pending, count: number): number =>
  target.tail === true ? count - 1 : target.index;

/** Passes after a jump in which it is re-aimed while the window grows to hold its target. */
const JUMP_VERIFY_PASSES = 8;

const TAIL: Pending = { kind: "tail", index: 0, align: "end" };

interface Placed {
  readonly top: number;
  readonly height: number;
}

export interface FeedHost {
  readonly rootProps: {
    readonly ref: (handle: DirectHandle | null) => void;
    readonly onLayoutChange: (event: LayoutEvent) => void;
    readonly onKeyDown: (event: { key: string; preventDefault(): void }) => void;
  };
  readonly register: (key: Key, handle: DirectHandle | null) => void;
  /** An item was laid out. */
  readonly request: () => void;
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

/** The share of a placed item above the viewport, for an item taller than the viewport only. */
function shareAbove(placed: Placed | null, viewport: number): number {
  if (placed === null || placed.height <= viewport) return 0;
  return Math.min(Math.max(0, -placed.top), placed.height - 1) / placed.height;
}

interface ReportState {
  atTail: boolean;
  /**
   * The feed is meant to stay at its tail: it was there and only the content or the viewport moved
   * away from it, never the user. Content that grows (a streaming reply, a narrower width) leaves
   * `atTail` false for a pass without ending it.
   */
  following: boolean;
  /** The extent and viewport rows of the last pass: `following` ends when the offset moves alone. */
  extent: number;
  viewport: number;
  reachedStart: boolean;
  first: number;
  /**
   * The share of the first visible item above the viewport when that item is taller than it: a
   * rewrap keeps reading there. A shorter item fits, so a rewrap shows it whole from its top.
   */
  into: number;
  last: number;
}

function report<T>(
  props: VirtualFeedProps<T>,
  state: ReportState,
  win: FeedWindow,
  view: {
    readonly viewport: number;
    readonly offset: number;
    readonly extent: number;
    readonly margin: number;
    readonly first: number;
    readonly into: number;
    readonly lastVisible: number;
  },
): void {
  const { viewport, offset, extent, margin, first, into, lastVisible } = view;
  const atTail = win.end >= props.items.length && offset + viewport >= extent;
  if (atTail !== state.atTail) {
    state.atTail = atTail;
    props.onTailChange?.(atTail);
    if (!atTail) props.onLeaveTail?.();
  }
  const reachedStart = win.start === 0 && offset < margin;
  if (reachedStart && !state.reachedStart) props.onStartReached?.();
  state.reachedStart = reachedStart;
  if (first >= 0) state.into = into;
  if (first >= 0 && (first !== state.first || lastVisible !== state.last)) {
    state.first = first;
    state.last = lastVisible;
    props.onVisibleRangeChange?.({ first, last: lastVisible });
  }
}

/** Ends `following` when the offset moved on its own: content and viewport changes keep it. */
function keepFollowing(
  state: ReportState,
  followTail: boolean,
  extent: number,
  viewport: number,
): void {
  const unmoved = extent !== state.extent || viewport !== state.viewport;
  state.following = followTail && (state.atTail || (state.following && unmoved));
  state.extent = extent;
  state.viewport = viewport;
}

const initialReport = (): ReportState => ({
  atTail: true,
  following: true,
  extent: 0,
  viewport: 0,
  reachedStart: false,
  first: -1,
  into: 0,
  last: -1,
});

interface Geometry {
  readonly viewport: number;
  readonly offset: number;
  readonly extent: number;
}

/**
 * Scrolls to the end unless already there: a request lands on the next frame as given, so asking
 * for the current offset would pin it even if that frame shrinks the viewport. Returns the geometry
 * with the requested offset, so the next pass can tell whether the frame moved it.
 */
function scrollToTail(handle: DirectHandle, view: Geometry): Geometry {
  const end = Math.max(0, view.extent - view.viewport);
  if (end !== view.offset) handle.scrollTo(end);
  return { ...view, offset: end };
}

/**
 * An offset the feed asked for that no accepted frame shows yet: `from` is the offset it was asked
 * at, so it is spent as soon as the reported offset differs. The host keeps only the last absolute
 * request, so the next one has to start from this one, not from the offset still on screen.
 */
interface Asked {
  readonly from: number;
  readonly to: number;
}

/** Milliseconds after which a correction no frame confirmed is taken as overridden by a gesture. */
const CORRECTION_CHECK_MS = 250;

interface Held {
  readonly key: Key;
  readonly top: number;
  readonly offset: number;
}

/**
 * Content inserted above the first visible item pushes it down. The layout's scroll anchoring does
 * not act at the scroll origin (as CSS specifies), so the offset is moved by hand, at every offset.
 * Returns the rows to scroll by, and remembers the first visible item for the next pass.
 */
function useFirstKept<T>(
  items: readonly T[],
  getKey: (item: T, index: number) => Key,
  handles: ReadonlyMap<Key, DirectHandle>,
  placement: (index: number, containerRow: number) => Placed | null,
  correct: (offset: number, to: number) => void,
): (
  containerRow: number,
  offset: number,
  first: number,
  enabled: boolean,
  live: boolean,
) => boolean {
  const held = useRef<Held | null>(null);
  return (containerRow, offset, first, enabled, live) => {
    // At the live end the tail is what stays put, not the first item.
    const kept = live ? null : held.current;
    const row = kept === null ? undefined : handles.get(kept.key)?.getRect()?.row;
    if (kept !== null && row !== undefined && offset === kept.offset) {
      const shift = row - containerRow - kept.top;
      if (shift !== 0 && enabled) {
        held.current = { ...kept, top: kept.top + shift };
        correct(offset, offset + shift);
        return true;
      }
    }
    const item = items[first];
    const top = placement(first, containerRow)?.top;
    held.current =
      item === undefined || top === undefined ? null : { key: getKey(item, first), top, offset };
    return false;
  };
}

interface Repin {
  readonly key: string;
  readonly offset: number;
}

/**
 * The feed was at its tail and the viewport shrank or content grew without the offset moving: the
 * frame applied an offset requested before that change. The user did not scroll, so it stays.
 * `repinned` holds the geometry last re-pinned for, so one geometry re-pins once, and the offset
 * requested: the frame applying it late is the feed arriving at its tail, not the user leaving it.
 */
function lostTail(
  state: ReportState,
  before: number,
  view: Geometry,
  repinned: RefObject<Repin>,
): boolean {
  const key = `${view.extent}:${view.viewport}`;
  const moved = view.offset !== before && view.offset !== repinned.current.offset;
  if (!state.atTail || moved || view.offset >= view.extent - view.viewport) return false;
  if (repinned.current.key === key) return false;
  repinned.current = { key, offset: view.extent - view.viewport };
  return true;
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

function placementOf<T>(
  items: readonly T[],
  getKey: (item: T, index: number) => Key,
  handles: ReadonlyMap<Key, DirectHandle>,
  containerRow: number,
  index: number,
): Placed | null {
  const item = items[index];
  const rect = item === undefined ? undefined : handles.get(getKey(item, index))?.getRect();
  if (rect === null || rect === undefined) return null;
  return { top: rect.row - containerRow, height: rect.height };
}

function useHandleRegistry(): readonly [
  ReadonlyMap<Key, DirectHandle>,
  (key: Key, handle: DirectHandle | null) => void,
] {
  const [handles] = useState(() => new Map<Key, DirectHandle>());
  const register = useCallback(
    (key: Key, handle: DirectHandle | null): void => {
      if (handle === null) handles.delete(key);
      else handles.set(key, handle);
    },
    [handles],
  );
  return [handles, register];
}

function useScrollBy(
  root: RefObject<DirectHandle | null>,
  last: RefObject<{ viewport: number }>,
  askedRef: RefObject<Asked | null>,
  recheckRef: RefObject<() => void>,
  release: () => void,
  stateRef: RefObject<ReportState>,
): VirtualFeedHandle["scrollBy"] {
  return useCallback(
    (delta, unit = "row") => {
      const handle = root.current;
      const at = handle?.getScroll();
      if (handle === null || at === null || at === undefined) return;
      const rows = unit === "viewport" ? delta * last.current.viewport : delta;
      const from = at.offset.row;
      const start = askedRef.current?.from === from ? askedRef.current.to : from;
      const to = Math.max(0, start + Math.round(rows));
      askedRef.current = { from, to };
      release();
      // Leaving the end stops the following; a pass that reaches it again starts it again.
      if (to < from) stateRef.current.following = false;
      handle.scrollTo(to, { smooth: false });
      // An offset that stays where it is brings no frame, so nothing else would mount what is above.
      if (to === from) recheckRef.current();
    },
    [root, last, askedRef, recheckRef, release, stateRef],
  );
}

type Jump = (target: Pending) => void;

/** Wheel reports over the feed, seen before the host scrolls whatever is under the pointer. */
function useWheelOver(root: RefObject<DirectHandle | null>, onWheel: () => void): void {
  useEffect(() => {
    const instance = root.current === null ? undefined : instanceOfHandle(root.current);
    const host = instance === undefined ? undefined : focusHostOf(instance);
    return host?.subscribePointer((event) => {
      if (event.phase === "wheel" && isPointerOver(root.current, event)) onWheel();
    });
  }, [root, onWheel]);
}

function useFeedControls(
  ref: Ref<VirtualFeedHandle> | undefined,
  jump: Jump,
  scrollBy: VirtualFeedHandle["scrollBy"],
  count: number,
  state: RefObject<ReportState>,
  release: () => void,
): (event: { key: string; preventDefault(): void }) => void {
  useImperativeHandle(
    ref,
    () => ({
      jumpToTail: () => jump({ kind: "tail", index: 0, align: "end" }),
      scrollToIndex: (index, align = "nearest") =>
        jump({ kind: "index", index: Math.max(0, Math.min(Math.trunc(index), count - 1)), align }),
      scrollBy,
      isAtTail: () => state.current.atTail,
    }),
    [jump, scrollBy, count, state],
  );
  return useCallback(
    (event) => {
      if (event.key === "Home") {
        event.preventDefault();
        jump({ kind: "index", index: 0, align: "start" });
      } else if (event.key === "End") {
        event.preventDefault();
        jump({ kind: "tail", index: 0, align: "end" });
      } else if (SCROLL_KEYS.has(event.key)) release();
    },
    [jump, release],
  );
}

/**
 * The container's layout events: they keep the viewport rows current and ask for a pass. A new
 * width rewraps every item: a feed that was following its tail returns to it, any other brings the
 * first visible item back to the top, as the rewrapped content cannot hold it where it was.
 */
function useLayoutEvents(
  lastRef: RefObject<{ viewport: number; offset: number; extent: number }>,
  pendingRef: RefObject<Pending | null>,
  stateRef: RefObject<ReportState>,
  request: () => void,
): (event: LayoutEvent) => void {
  const width = useRef(0);
  return useCallback(
    (event) => {
      const { width: columns, height } = event.contentRect;
      const rewrapped = width.current !== 0 && columns !== width.current;
      width.current = columns;
      lastRef.current = { ...lastRef.current, viewport: height };
      const { first, into, atTail, following } = stateRef.current;
      if (rewrapped && first >= 0 && (atTail || following)) pendingRef.current = TAIL;
      else if (rewrapped && first >= 0)
        pendingRef.current = { kind: "index", index: first, align: "start", into };
      request();
    },
    [lastRef, pendingRef, stateRef, request],
  );
}

function scanWindow(
  window: FeedWindow,
  viewport: number,
  placement: (index: number) => Placed | null,
): { heights: (number | null)[]; first: number; into: number; lastVisible: number } {
  const heights: (number | null)[] = [];
  let first = -1;
  let lastVisible = -1;
  for (let index = window.start; index < window.end; index += 1) {
    const placed = placement(index);
    heights.push(placed === null ? null : placed.height);
    if (placed !== null && placed.top + placed.height > 0 && placed.top < viewport) {
      if (first < 0) first = index;
      lastVisible = index;
    }
  }
  const into = first < 0 ? 0 : shareAbove(placement(first), viewport);
  return { heights, first, into, lastVisible };
}

/**
 * The host clamps a jump to the mounted content, so a target near the window's edge lands short
 * until the window grows. Re-aims at the target from its placement while the window settles; only
 * the ends of the list, not those of the window, may keep the target from where it was asked.
 */
function reaim(
  verifying: RefObject<{ readonly target: Pending; passes: number } | null>,
  handle: DirectHandle | null,
  window: FeedWindow,
  { offset, viewport, extent }: Geometry,
  placement: (index: number, containerRow: number) => Placed | null,
  count: number,
): void {
  const check = verifying.current;
  if (check === null || handle === null) return;
  const index = aimedIndex(check.target, count);
  const placed = placement(index, handle.getRect()?.row ?? 0);
  // The newest item has just arrived: its frame is on the way.
  if (placed === null && check.target.tail === true && --check.passes >= 0) return;
  if (placed === null || index < window.start || index >= window.end || --check.passes < 0) {
    verifying.current = null;
    return;
  }
  const wanted = aim(check.target, offset, viewport, placed);
  const end = Math.max(0, extent - viewport);
  const short = (wanted < 0 && window.start > 0) || (wanted > end && window.end < count);
  const nearest = Math.max(0, Math.min(wanted, end));
  if (nearest === offset && !short) verifying.current = null;
  else if (wanted !== offset) handle.scrollTo(Math.max(0, wanted));
}

interface FeedTuning {
  readonly overscan: number;
  readonly estimatedItemHeight: number;
  readonly initialItems: number;
  readonly followTail: boolean;
  readonly startAtTail: boolean;
}

interface Settle {
  readonly pendingRef: RefObject<Pending | null>;
  readonly verifyingRef: RefObject<{ readonly target: Pending; passes: number } | null>;
  readonly lastRef: RefObject<Geometry>;
  readonly handle: DirectHandle | null;
  readonly window: FeedWindow;
  readonly count: number;
  /** A window change is on its way. */
  readonly awaiting: boolean;
  readonly placement: (index: number, containerRow: number) => Placed | null;
}

/** Scrolls when the target is laid out; returns whether the pending jump is done. */
function settleJump(jump: Settle): boolean {
  const { pendingRef, verifyingRef, lastRef, handle, window, count, placement } = jump;
  const wanted = pendingRef.current;
  if (wanted === null || handle === null) return true;
  if (wanted.kind === "tail") {
    if (window.end < count || jump.awaiting) return false;
    lastRef.current = scrollToTail(handle, lastRef.current);
    return true;
  }
  const containerRow = handle.getRect()?.row ?? 0;
  if (!laidOut(window, (index) => placement(index, containerRow) !== null)) return false;
  const index = aimedIndex(wanted, count);
  const placed = placement(index, containerRow);
  if (placed === null || index < window.start || index >= window.end) return false;
  const { viewport, offset } = lastRef.current;
  handle.scrollTo(Math.max(0, aim(wanted, offset, viewport, placed)));
  verifyingRef.current = { target: wanted, passes: JUMP_VERIFY_PASSES };
  return true;
}

/** Offsets the feed asks for itself, and the pass that follows one no frame confirmed. */
function useCorrections(root: RefObject<DirectHandle | null>) {
  const askedRef = useRef<Asked | null>(null);
  const passesRef = useRef(0);
  const recheckRef = useRef<() => void>(() => undefined);
  const correct = useCallback(
    (offset: number, to: number): void => {
      askedRef.current = { from: offset, to };
      root.current?.scrollTo(to);
      // A wheel report in the same frame can cancel the move out: no frame follows, so look again.
      const pass = passesRef.current;
      startTimer(
        () => {
          if (passesRef.current === pass) recheckRef.current();
        },
        CORRECTION_CHECK_MS,
        { unref: true },
      );
    },
    [root],
  );
  return { askedRef, passesRef, recheckRef, correct };
}

/** A person who scrolls ends the jump: a target still waiting or being checked would move them back. */
function useRelease(
  root: RefObject<DirectHandle | null>,
  pendingRef: RefObject<Pending | null>,
  verifyingRef: RefObject<{ readonly target: Pending; passes: number } | null>,
): () => void {
  const release = useCallback((): void => {
    pendingRef.current = null;
    verifyingRef.current = null;
  }, [pendingRef, verifyingRef]);
  useWheelOver(root, release);
  return release;
}

/**
 * Schedules passes over the feed. Returns the one a layout event asks for; `recheckRef` gets the one
 * no frame asked for, which waits while a window is still being mounted and brings its own.
 */
function usePasses(
  process: () => void,
  scheduledRef: RefObject<boolean>,
  awaitingRef: RefObject<boolean>,
  recheckRef: RefObject<() => void>,
): () => void {
  /** Item and container layout events arrive in bursts: one pass after the burst. */
  const request = useCallback((): void => {
    awaitingRef.current = false;
    if (scheduledRef.current) return;
    scheduledRef.current = true;
    queueMicrotask(() => process());
  }, [process, scheduledRef, awaitingRef]);
  useEffect(() => {
    recheckRef.current = () => {
      if (!awaitingRef.current) request();
    };
  }, [recheckRef, request, awaitingRef]);
  return request;
}

export function useFeedHost<T>(
  props: VirtualFeedProps<T>,
  tuning: FeedTuning,
  current: FeedWindow,
  setWin: Dispatch<SetStateAction<FeedWindow>>,
  ref: Ref<VirtualFeedHandle> | undefined,
): FeedHost {
  const { items, getKey } = props;
  const { overscan, estimatedItemHeight, initialItems, followTail, startAtTail } = tuning;
  const root = useRef<DirectHandle | null>(null);
  const pending = useRef<Pending | null>(startAtTail ? TAIL : null);
  const trimmed = useRef(false);
  const verifying = useRef<{ readonly target: Pending; passes: number } | null>(null);
  const scheduled = useRef(false);
  /** A window change was issued and the host has not reported a frame for it yet. */
  const awaiting = useRef(false);
  const shifted = useRef("");
  const last = useRef({ viewport: 0, offset: 0, extent: 0 });
  const repinned = useRef<Repin>({ key: "", offset: -1 });
  const state = useRef<ReportState>(initialReport());
  const [handles, register] = useHandleRegistry();
  const placement = (index: number, containerRow: number): Placed | null =>
    placementOf(items, getKey, handles, containerRow, index);
  const { askedRef, passesRef, recheckRef, correct } = useCorrections(root);
  const keepFirst = useFirstKept(items, getKey, handles, placement, correct);

  const settle = (): boolean =>
    settleJump({
      pendingRef: pending,
      verifyingRef: verifying,
      lastRef: last,
      handle: root.current,
      window: current,
      count: items.length,
      awaiting: awaiting.current,
      placement,
    });

  const process = useEvent((): void => {
    scheduled.current = false;
    passesRef.current += 1;
    const scroll = root.current?.getScroll();
    if (scroll === null || scroll === undefined) return;
    const { viewport, offset: before } = last.current;
    const offset = scroll.offset.row;
    const extent = scroll.extent.height;
    last.current = { viewport, offset, extent };
    const following = followTail && pending.current === null && current.end >= items.length;
    if (following && root.current && lostTail(state.current, before, last.current, repinned)) {
      last.current = scrollToTail(root.current, last.current);
      return;
    }
    const containerRow = root.current?.getRect()?.row ?? 0;
    const seen = scanWindow(current, viewport, (index) => placement(index, containerRow));
    const { heights, first, into, lastVisible } = seen;
    // A jump this pass issued moves the offset: plan the window from the frame that shows it.
    if (pending.current !== null && settle()) {
      pending.current = null;
      return;
    }
    // A jump asks the host for an offset it keeps even when trimming leaves less content: restate
    // the real one, or a feed that does not follow its tail would follow it.
    if (trimmed.current) {
      trimmed.current = false;
      if (!followTail) root.current?.scrollTo(offset);
    }
    // The pass that finds a jump at its target still belongs to the jump: nothing else is held.
    const jumping = verifying.current !== null;
    reaim(verifying, root.current, current, last.current, placement, items.length);
    if (heights.includes(null)) return;
    const live = followTail && state.current.following && offset + viewport >= extent;
    if (keepFirst(containerRow, offset, first, !jumping, live)) return;
    const margin = Math.ceil(overscan * viewport);
    const next = planWindow(
      current,
      items.length,
      { viewport, offset, extent, heights },
      margin,
      estimatedItemHeight,
    );
    if (next !== null) {
      trimmed.current = next.start > current.start;
      awaiting.current = true;
      setWin(windowOf(items, getKey, next.start, next.end));
    }
    report(props, state.current, current, { ...last.current, margin, first, into, lastVisible });
    keepFollowing(state.current, followTail, extent, viewport);
  });

  const request = usePasses(process, scheduled, awaiting, recheckRef);
  const onLayoutChange = useLayoutEvents(last, pending, state, request);

  const release = useRelease(root, pending, verifying);
  const jump = useEvent((target: Pending): void => {
    askedRef.current = null;
    // A jump is a choice; aiming the last item's end is the tail, so a viewport that shrinks
    // before the first pass has measured it must not leave the feed behind.
    const newest = target.align === "end" && target.index === items.length - 1;
    state.current.following = followTail && (target.kind === "tail" || newest);
    pending.current =
      followTail && target.kind === "index" && newest ? { ...target, tail: true } : target;
    if (settle()) {
      pending.current = null;
      return;
    }
    awaiting.current = true;
    setWin(
      target.kind === "tail"
        ? edgeWindow(items, getKey, initialItems, "tail")
        : windowAround(items, getKey, target.index, initialItems),
    );
  });
  // A prepended page moves the window without moving any mounted item: no frame follows it.
  useEffect(() => {
    const signature = `${current.start}:${String(current.anchorKey)}:${current.count}`;
    if (shifted.current === signature) return;
    shifted.current = signature;
    if (!awaiting.current) process();
  });
  const onKeyDown = useFeedControls(
    ref,
    jump,
    useScrollBy(root, last, askedRef, recheckRef, release, state),
    items.length,
    state,
    release,
  );
  const rootRef = useCallback((handle: DirectHandle | null): void => {
    root.current = handle;
  }, []);
  return { rootProps: { ref: rootRef, onLayoutChange, onKeyDown }, register, request };
}
