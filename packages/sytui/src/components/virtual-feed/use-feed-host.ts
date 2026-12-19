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
import type { DirectHandle } from "../../react/index.ts";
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
}

/** Passes after a jump in which it is re-aimed while the window grows to hold its target. */
const JUMP_VERIFY_PASSES = 8;

const TAIL: Pending = { kind: "tail", index: 0, align: "end" };

interface Placed {
  readonly top: number;
  readonly height: number;
}

/** What the feed's scroll container and its items need from the host logic. */
export interface FeedHost {
  /** Spread on the scroll container. */
  readonly rootProps: {
    readonly ref: (handle: DirectHandle | null) => void;
    readonly onLayoutChange: (event: LayoutEvent) => void;
    readonly onKeyDown: (event: { key: string; preventDefault(): void }) => void;
  };
  /** Called with an item's key and handle as it mounts (handle) and unmounts (null). */
  readonly register: (key: Key, handle: DirectHandle | null) => void;
  /** An item was laid out. */
  readonly request: () => void;
}

/** A scroll target that does not move when the item is already in view (`nearest`) or aligns it. */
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

const aim = (target: Pending, offset: number, viewport: number, placed: Placed): number =>
  Math.max(
    0,
    targetOffset(target.align, offset, viewport, placed) +
      Math.round((target.into ?? 0) * placed.height),
  );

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

/** Raises the callbacks for what the viewport now shows, once per change. */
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

/** The first visible item as the last settled pass saw it: where it sat at which scroll offset. */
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
  root: { readonly current: DirectHandle | null },
): (containerRow: number, offset: number, first: number, enabled: boolean) => boolean {
  const held = useRef<Held | null>(null);
  return (containerRow, offset, first, enabled) => {
    const kept = held.current;
    const row = kept === null ? undefined : handles.get(kept.key)?.getRect()?.row;
    if (kept !== null && row !== undefined && offset === kept.offset) {
      const shift = row - containerRow - kept.top;
      if (shift !== 0) {
        if (!enabled) return false;
        held.current = { ...kept, top: kept.top + shift };
        root.current?.scrollTo(offset + shift);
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

/** Where item `index` sits in the viewport, from the host's last accepted frame; null before it is placed. */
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

/** The handles of the mounted items by key, and the ref callback that fills it. */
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

/** Relative scroll for the imperative handle, by rows or by whole viewports. */
function useScrollBy(
  root: RefObject<DirectHandle | null>,
  last: RefObject<{ viewport: number }>,
): VirtualFeedHandle["scrollBy"] {
  return useCallback(
    (delta, unit = "row") => {
      const handle = root.current;
      const at = handle?.getScroll();
      if (handle === null || at === null || at === undefined) return;
      const rows = unit === "viewport" ? delta * last.current.viewport : delta;
      handle.scrollTo(Math.max(0, at.offset.row + Math.round(rows)), { smooth: false });
    },
    [root, last],
  );
}

type Jump = (target: Pending) => void;

/** The imperative handle of a feed and the Home/End keys of its container. */
function useFeedControls(
  ref: Ref<VirtualFeedHandle> | undefined,
  jump: Jump,
  scrollBy: VirtualFeedHandle["scrollBy"],
  count: number,
  state: RefObject<ReportState>,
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
      }
    },
    [jump],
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

/** The mounted items' heights (null for one not laid out yet) and which of them the viewport shows. */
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
 * until the window grows. Re-aims at the target from its placement while the window settles.
 */
function reaim(
  verifying: RefObject<{ readonly target: Pending; passes: number } | null>,
  handle: DirectHandle | null,
  window: FeedWindow,
  offset: number,
  viewport: number,
  placement: (index: number, containerRow: number) => Placed | null,
): void {
  const check = verifying.current;
  if (check === null || handle === null) return;
  const { index } = check.target;
  const placed = placement(index, handle.getRect()?.row ?? 0);
  if (placed === null || index < window.start || index >= window.end || --check.passes < 0) {
    verifying.current = null;
    return;
  }
  const wanted = aim(check.target, offset, viewport, placed);
  if (wanted === offset) verifying.current = null;
  else handle.scrollTo(wanted);
}

interface FeedTuning {
  readonly overscan: number;
  readonly estimatedItemHeight: number;
  readonly initialItems: number;
  readonly followTail: boolean;
  readonly startAtTail: boolean;
}

/**
 * The host side of a `VirtualFeed`: reads the geometry the host reports for the container and the
 * mounted items, moves the mounted window, runs jumps and raises the tail and range callbacks.
 */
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
  const keepFirst = useFirstKept(items, getKey, handles, placement, root);

  /** Scrolls when the target is laid out; returns whether the pending jump is done. */
  const settle = (): boolean => {
    const wanted = pending.current;
    const handle = root.current;
    if (wanted === null || handle === null) return true;
    if (wanted.kind === "tail") {
      if (current.end < items.length || awaiting.current) return false;
      last.current = scrollToTail(handle, last.current);
      return true;
    }
    const containerRow = handle.getRect()?.row ?? 0;
    if (!laidOut(current, (index) => placement(index, containerRow) !== null)) return false;
    const placed = placement(wanted.index, containerRow);
    if (placed === null || wanted.index < current.start || wanted.index >= current.end)
      return false;
    const { viewport, offset } = last.current;
    handle.scrollTo(aim(wanted, offset, viewport, placed));
    verifying.current = { target: wanted, passes: JUMP_VERIFY_PASSES };
    return true;
  };

  /** Re-reads the host's geometry of the viewport and the mounted items and acts on it. */
  const process = useEvent((): void => {
    scheduled.current = false;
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
    reaim(verifying, root.current, current, offset, viewport, placement);
    if (heights.includes(null)) return;
    if (keepFirst(containerRow, offset, first, verifying.current === null)) return;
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

  /** Item and container layout events arrive in bursts: one pass after the burst. */
  const request = useCallback((): void => {
    awaiting.current = false;
    if (scheduled.current) return;
    scheduled.current = true;
    queueMicrotask(() => process());
  }, [process]);
  const onLayoutChange = useLayoutEvents(last, pending, state, request);

  const jump = useEvent((target: Pending): void => {
    pending.current = target;
    // A jump is a choice; aiming the last item's end is the tail, so a viewport that shrinks
    // before the first pass has measured it must not leave the feed behind.
    state.current.following =
      followTail &&
      (target.kind === "tail" || (target.align === "end" && target.index === items.length - 1));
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
  const onKeyDown = useFeedControls(ref, jump, useScrollBy(root, last), items.length, state);
  const rootRef = useCallback((handle: DirectHandle | null): void => {
    root.current = handle;
  }, []);
  return { rootProps: { ref: rootRef, onLayoutChange, onKeyDown }, register, request };
}
