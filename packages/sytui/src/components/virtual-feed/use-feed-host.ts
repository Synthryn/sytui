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
import type { VirtualFeedHandle, VirtualFeedProps } from "./types.ts";
import {
  reaim,
  scrollToTail,
  settleJump,
  TAIL,
  type Check,
  type Geometry,
  type Pending,
  type Placed,
  type Scroller,
} from "./jump.ts";
import { edgeWindow, planWindow, windowAround, windowOf, type FeedWindow } from "./window.ts";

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
  jumping: boolean,
): void {
  // A jump still on its way to the tail moves the offset itself.
  const unmoved = jumping || extent !== state.extent || viewport !== state.viewport;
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

interface JumpRefs {
  readonly rootRef: RefObject<DirectHandle | null>;
  readonly askedRef: RefObject<Asked | null>;
  readonly pendingRef: RefObject<Pending | null>;
  readonly verifyingRef: RefObject<Check | null>;
  readonly lastRef: RefObject<Geometry>;
  readonly stateRef: RefObject<ReportState>;
  readonly followTail: boolean;
  readonly count: number;
}

/**
 * A jump that found the end on screen asked for the offset it stood at, so no layout may follow.
 * The next frame ends it where that still shows the end and no item has arrived: content that grows
 * later is not its business.
 */
function useIdleJump(
  root: RefObject<DirectHandle | null>,
  verifyingRef: RefObject<Check | null>,
  count: number,
): () => void {
  return useEvent((): void => {
    const check = verifyingRef.current;
    if (check?.idle !== true || check.count !== count) return;
    const offset = root.current?.getScroll()?.offset.row;
    if (offset !== undefined && offset >= check.asked) verifyingRef.current = null;
  });
}

/** Aims a jump: scrolls now if the frame on screen can, else has `mount` bring its target. */
function useJump(
  settle: (jumped: boolean) => boolean,
  mount: (aimed: Pending) => void,
  refs: JumpRefs,
): Jump {
  return useEvent((target: Pending): void => {
    const { rootRef, askedRef, pendingRef, verifyingRef, lastRef, stateRef, followTail, count } =
      refs;
    askedRef.current = null;
    verifyingRef.current = null;
    // A jump is a choice; aiming the last item's end is the tail, so a viewport that shrinks
    // before the first pass has measured it must not leave the feed behind.
    const newest = target.align === "end" && target.index === count - 1;
    stateRef.current.following = followTail && (target.kind === "tail" || newest);
    const aimed = stateRef.current.following ? TAIL : target;
    pendingRef.current = aimed;
    // The frame on screen, not what an earlier call asked for and no frame shows yet.
    const scroll = rootRef.current?.getScroll();
    if (scroll !== null && scroll !== undefined)
      lastRef.current = {
        ...lastRef.current,
        offset: scroll.offset.row,
        extent: scroll.extent.height,
      };
    if (settle(true)) pendingRef.current = null;
    else mount(aimed);
  });
}

/**
 * Watches for what ends a jump: every scroll of the feed that it did not ask for itself, whoever
 * asks (a wheel, a key, focus that moves to an item, the app), and a press on it, which starts the
 * drags that scroll it. `onShown` hears of every frame that reached the terminal. Returns the
 * container as the feed itself scrolls it.
 */
function useScrollRequests(
  root: RefObject<DirectHandle | null>,
  onOther: () => void,
  onShown: () => void,
): RefObject<Scroller | null> {
  const ownRef = useRef(false);
  const feedRef = useRef<Scroller | null>(null);
  useEffect(() => {
    const handle = root.current;
    if (handle === null) return undefined;
    feedRef.current = {
      getRect: () => handle.getRect(),
      scrollTo: (to) => {
        ownRef.current = true;
        handle.scrollTo(to);
        ownRef.current = false;
      },
    };
    // A handle from another copy of the library has no host here: the feed still scrolls itself.
    const instance = instanceOfHandle(handle);
    const host = instance === undefined ? undefined : focusHostOf(instance);
    const stops =
      instance === undefined || host === undefined
        ? []
        : [
            host.subscribeScrollRequest((moves) => {
              if (!ownRef.current && moves(instance.handle.node)) onOther();
            }),
            host.subscribePointer((event) => {
              if (event.phase === "press" && isPointerOver(root.current, event)) onOther();
            }),
            host.subscribeCommit(onShown),
          ];
    return () => {
      for (const stop of stops) stop();
      feedRef.current = null;
    };
  }, [root, onOther, onShown]);
  return feedRef;
}

/** Any other scroll ends the jump: a target still waiting or being checked would undo it. */
function useRelease(
  pendingRef: RefObject<Pending | null>,
  verifyingRef: RefObject<Check | null>,
  stateRef: RefObject<ReportState>,
): () => void {
  return useCallback((): void => {
    if (pendingRef.current !== null || verifyingRef.current !== null)
      stateRef.current.following = false;
    pendingRef.current = null;
    verifyingRef.current = null;
  }, [pendingRef, verifyingRef, stateRef]);
}

/** Everything that ends a jump, and the container as the feed itself scrolls it. */
function useJumpEnd(
  root: RefObject<DirectHandle | null>,
  pendingRef: RefObject<Pending | null>,
  verifyingRef: RefObject<Check | null>,
  stateRef: RefObject<ReportState>,
  count: number,
): { readonly feed: RefObject<Scroller | null>; readonly release: () => void } {
  const release = useRelease(pendingRef, verifyingRef, stateRef);
  const settled = useIdleJump(root, verifyingRef, count);
  return { feed: useScrollRequests(root, release, settled), release };
}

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

/** The share of a placed item above the viewport, for an item taller than the viewport only. */
function shareAbove(placed: Placed | null, viewport: number): number {
  if (placed === null || placed.height <= viewport) return 0;
  return Math.min(Math.max(0, -placed.top), placed.height - 1) / placed.height;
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
function useCorrections(feedRef: RefObject<Scroller | null>) {
  const askedRef = useRef<Asked | null>(null);
  const passesRef = useRef(0);
  const recheckRef = useRef<() => void>(() => undefined);
  const correct = useCallback(
    (offset: number, to: number): void => {
      askedRef.current = { from: offset, to };
      feedRef.current?.scrollTo(to);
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
    [feedRef],
  );
  return { askedRef, passesRef, recheckRef, correct };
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

/** A prepended page moves the window without moving any mounted item: no frame follows it. */
function useShiftPass(
  window: FeedWindow,
  awaitingRef: RefObject<boolean>,
  process: () => void,
): void {
  const shifted = useRef("");
  useEffect(() => {
    const signature = `${window.start}:${String(window.anchorKey)}:${window.count}`;
    if (shifted.current === signature) return;
    shifted.current = signature;
    if (!awaitingRef.current) process();
  });
}

/** The container's handle, kept for the passes that read its frame. */
function useRootHandle(): readonly [
  RefObject<DirectHandle | null>,
  (handle: DirectHandle | null) => void,
] {
  const root = useRef<DirectHandle | null>(null);
  const attach = useCallback((handle: DirectHandle | null): void => {
    root.current = handle;
  }, []);
  return [root, attach];
}

/**
 * The planned window while an end just asked for is on its way: items dropped above only clamp it,
 * rows added above would leave it short, and the newest items stay until it shows.
 */
function narrowed(
  next: { readonly start: number; readonly end: number },
  current: FeedWindow,
): { readonly start: number; readonly end: number } {
  return { start: Math.max(next.start, current.start), end: Math.max(next.end, current.end) };
}

/** Brings the window that holds the target of a jump the frame on screen cannot take. */
function useAimedWindow<T>(
  { items, getKey }: VirtualFeedProps<T>,
  size: number,
  current: FeedWindow,
  awaitingRef: RefObject<boolean>,
  setWin: Dispatch<SetStateAction<FeedWindow>>,
): (aimed: Pending) => void {
  return (aimed) => {
    const tail = aimed.kind === "tail";
    // A window that already reaches the tail is on screen or on its way: replacing it would drop
    // what is being mounted, and one equal to it would bring no frame to wait for.
    if (!tail || current.end < items.length) awaitingRef.current = true;
    setWin((held) => {
      if (!tail) return windowAround(items, getKey, aimed.index, size);
      return held.end >= items.length ? held : edgeWindow(items, getKey, size, "tail");
    });
  };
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
  const [root, rootRef] = useRootHandle();
  const pending = useRef<Pending | null>(startAtTail ? TAIL : null);
  const trimmed = useRef(false);
  const verifying = useRef<Check | null>(null);
  const scheduled = useRef(false);
  /** A window change was issued and the host has not reported a frame for it yet. */
  const awaiting = useRef(false);
  const last = useRef({ viewport: 0, offset: 0, extent: 0 });
  const repinned = useRef<Repin>({ key: "", offset: -1 });
  const state = useRef<ReportState>(initialReport());
  const [handles, register] = useHandleRegistry();
  const placement = (index: number, containerRow: number): Placed | null =>
    placementOf(items, getKey, handles, containerRow, index);
  const { feed, release } = useJumpEnd(root, pending, verifying, state, items.length);
  const { askedRef, passesRef, recheckRef, correct } = useCorrections(feed);
  const keepFirst = useFirstKept(items, getKey, handles, placement, correct);

  const settle = (jumped = false): boolean =>
    settleJump({
      pendingRef: pending,
      verifyingRef: verifying,
      lastRef: last,
      handle: feed.current,
      window: current,
      count: items.length,
      awaiting: awaiting.current,
      jumped,
      placement,
    });

  const process = useEvent((): void => {
    scheduled.current = false;
    passesRef.current += 1;
    const scroll = root.current?.getScroll();
    const handle = feed.current;
    if (scroll === null || scroll === undefined || handle === null) return;
    const { viewport, offset: before } = last.current;
    const offset = scroll.offset.row;
    const extent = scroll.extent.height;
    last.current = { viewport, offset, extent };
    const following = followTail && pending.current === null && current.end >= items.length;
    if (following && lostTail(state.current, before, last.current, repinned)) {
      last.current = scrollToTail(handle, last.current);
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
      if (!followTail) handle.scrollTo(offset);
    }
    // The pass that finds a jump at its target still belongs to the jump: nothing else is held.
    const jumping = verifying.current !== null;
    const measured = !heights.includes(null);
    const count = items.length;
    const asked = reaim(
      verifying,
      handle,
      current,
      last.current,
      placement,
      count,
      measured,
      followTail,
    );
    if (!measured) return;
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
      const { start, end } = asked ? narrowed(next, current) : next;
      trimmed.current = start > current.start;
      // An unchanged window brings no frame to wait for.
      awaiting.current = start !== current.start || end !== current.end;
      setWin(windowOf(items, getKey, start, end));
    }
    report(props, state.current, current, { ...last.current, margin, first, into, lastVisible });
    const approaching = verifying.current?.target.kind === "tail";
    keepFollowing(state.current, followTail, extent, viewport, approaching);
  });

  const request = usePasses(process, scheduled, awaiting, recheckRef);
  const onLayoutChange = useLayoutEvents(last, pending, state, request);

  const mount = useAimedWindow(props, initialItems, current, awaiting, setWin);
  const jump = useJump(settle, mount, {
    rootRef: root,
    askedRef,
    pendingRef: pending,
    verifyingRef: verifying,
    lastRef: last,
    stateRef: state,
    followTail,
    count: items.length,
  });
  useShiftPass(current, awaiting, process);
  const onKeyDown = useFeedControls(
    ref,
    jump,
    useScrollBy(root, last, askedRef, recheckRef, release, state),
    items.length,
    state,
  );
  return { rootProps: { ref: rootRef, onLayoutChange, onKeyDown }, register, request };
}
