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
import type { LayoutEvent } from "../shared/events.ts";
import { useEvent } from "../shared/utils.ts";
import type { Placed, Scene } from "./jump.ts";
import type { VirtualFeedHandle, VirtualFeedProps } from "./types.ts";
import { useJump, useJumpMount, useOwnScroll, type FeedJump, type Other } from "./use-jump.ts";
import { planWindow, windowOf, type FeedWindow } from "./window.ts";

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
  release: FeedJump["release"],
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
      release("scroll");
      handle.scrollTo(to, { smooth: false });
      // An offset that stays where it is brings no frame, so nothing else would mount what is above.
      if (to === from) recheckRef.current();
    },
    [root, last, askedRef, recheckRef, release],
  );
}

function useFeedControls(
  ref: Ref<VirtualFeedHandle> | undefined,
  jump: FeedJump["start"],
  scrollBy: VirtualFeedHandle["scrollBy"],
  count: number,
  state: RefObject<ReportState>,
): (event: { key: string; preventDefault(): void }) => void {
  useImperativeHandle(
    ref,
    () => ({
      jumpToTail: () => jump(null, "end"),
      scrollToIndex: (index, align = "nearest") =>
        jump(Math.max(0, Math.min(Math.trunc(index), count - 1)), align),
      scrollBy,
      isAtTail: () => state.current.atTail,
    }),
    [jump, scrollBy, count, state],
  );
  return useCallback(
    (event) => {
      if (event.key === "Home") {
        event.preventDefault();
        jump(0, "start");
      } else if (event.key === "End") {
        event.preventDefault();
        jump(null, "end");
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
  rewrap: FeedJump["rewrap"],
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
      const { first, into, last, atTail, following } = stateRef.current;
      if (rewrapped && first >= 0) rewrap(first, into, atTail || following ? last : null);
      request();
    },
    [lastRef, rewrap, stateRef, request],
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

interface FeedTuning {
  readonly overscan: number;
  readonly estimatedItemHeight: number;
  readonly initialItems: number;
  readonly followTail: boolean;
  readonly startAtTail: boolean;
}

/** Offsets the feed asks for itself, and the pass that follows one no frame confirmed. */
function useCorrections(scrollTo: (row: number) => void) {
  const askedRef = useRef<Asked | null>(null);
  const passesRef = useRef(0);
  const recheckRef = useRef<() => void>(() => undefined);
  // A wheel report in the same frame can cancel a move out: no frame follows, so look again.
  const recheckLater = useCallback((): void => {
    const pass = passesRef.current;
    startTimer(
      () => {
        if (passesRef.current === pass) recheckRef.current();
      },
      CORRECTION_CHECK_MS,
      { unref: true },
    );
  }, []);
  const correct = useCallback(
    (offset: number, to: number): void => {
      askedRef.current = { from: offset, to };
      scrollTo(to);
      recheckLater();
    },
    [scrollTo, recheckLater],
  );
  return { askedRef, passesRef, recheckRef, recheckLater, correct };
}

/** Ends a jump for a scroll that takes over from it, and tells the frames older than that scroll. */
function useTakeover(root: RefObject<DirectHandle | null>, jump: FeedJump) {
  /** Where the feed stood at the takeover, until a pass has looked. */
  const from = useRef<number | null>(null);
  const release = useCallback(
    (by: Other): void => {
      const jumped = jump.phase() !== null;
      jump.release(by);
      if (jumped && jump.phase() === null && (by === "scroll" || by === "focus"))
        from.current = root.current?.getScroll()?.offset.row ?? null;
    },
    [root, jump],
  );
  const predates = useCallback((offset: number): boolean => {
    const older = from.current === offset;
    from.current = null;
    return older;
  }, []);
  return { release, predates };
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
  const { overscan, estimatedItemHeight, initialItems, followTail } = tuning;
  const root = useRef<DirectHandle | null>(null);
  const trimmed = useRef(false);
  const scheduled = useRef(false);
  /** A window change was issued and the host has not reported a frame for it yet. */
  const awaiting = useRef(false);
  const shifted = useRef("");
  const last = useRef({ viewport: 0, offset: 0, extent: 0 });
  const state = useRef<ReportState>(initialReport());
  const [handles, register] = useHandleRegistry();
  const placement = (index: number, containerRow: number): Placed | null =>
    placementOf(items, getKey, handles, containerRow, index);
  const follow = useCallback((follows: boolean): void => {
    state.current.following = follows;
  }, []);
  const jump = useJump(root, props, tuning, follow);
  const { release, predates } = useTakeover(root, jump);
  const scrollTo = useOwnScroll(root, release);
  const { askedRef, passesRef, recheckRef, recheckLater, correct } = useCorrections(scrollTo);
  const keepFirst = useFirstKept(items, getKey, handles, placement, correct);

  /** What the last accepted frame shows, and this render mounts. */
  const scene = (): Scene => {
    const at = root.current?.getScroll();
    const containerRow = root.current?.getRect()?.row ?? 0;
    return {
      view: {
        viewport: last.current.viewport,
        offset: at?.offset.row ?? 0,
        extent: at?.extent.height ?? 0,
      },
      window: current,
      count: items.length,
      keyOf: (index) => {
        const item = items[index];
        return item === undefined ? undefined : getKey(item, index);
      },
      placed: (index) => placement(index, containerRow),
      scrollTo,
      now: () => performance.now(),
    };
  };

  const process = useEvent((): void => {
    scheduled.current = false;
    passesRef.current += 1;
    const scroll = root.current?.getScroll();
    if (scroll === null || scroll === undefined) return;
    const now = scene();
    const { viewport, offset, extent } = now.view;
    last.current = now.view;
    const phase = jump.phase();
    // What a jump just asked for moves the offset: plan the window from the frame that shows it.
    if (jump.run(now) === "moving") return;
    // So does a scroll that ended one: an older frame still has the jump's items out of sight.
    if (predates(offset)) return recheckLater();
    const containerRow = root.current?.getRect()?.row ?? 0;
    const { heights, first, into, lastVisible } = scanWindow(current, viewport, now.placed);
    // A jump asks the host for an offset it keeps even when trimming leaves less content: restate
    // the real one, or a feed that does not follow its tail would follow it.
    if (trimmed.current) {
      trimmed.current = false;
      if (!followTail) scrollTo(offset);
    }
    // The pass that finds a jump at its target still belongs to the jump: nothing else is held.
    const jumping = phase === "mount" || phase === "asked";
    if (heights.includes(null)) return;
    const { atTail, following } = state.current;
    const live = followTail && (atTail || following) && offset + viewport >= extent;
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
  const onLayoutChange = useLayoutEvents(last, jump.rewrap, state, request);

  // A prepended page moves the window without moving any mounted item: no frame follows it.
  useEffect(() => {
    const signature = `${current.start}:${String(current.anchorKey)}:${current.count}`;
    if (shifted.current === signature) return;
    shifted.current = signature;
    if (!awaiting.current) process();
  });
  const onKeyDown = useFeedControls(
    ref,
    useEvent((index, align) => {
      askedRef.current = null;
      jump.start(index, align);
    }),
    useScrollBy(root, last, askedRef, recheckRef, release),
    items.length,
    state,
  );
  // After the handle is given out: a jump asked for while mounting is in the first frame.
  useJumpMount(jump, props, initialItems, scene, awaiting, setWin);
  const rootRef = useCallback((handle: DirectHandle | null): void => {
    root.current = handle;
  }, []);
  return { rootProps: { ref: rootRef, onLayoutChange, onKeyDown }, register, request };
}
