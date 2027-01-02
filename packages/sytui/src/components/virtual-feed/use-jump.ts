import {
  useCallback,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  focusHostOf,
  instanceOfHandle,
  isPointerOver,
  type ScrollRequestSource,
} from "../../react/direct/public-instance.ts";
import type { DirectHandle } from "../../react/index.ts";
import { useEvent } from "../shared/utils.ts";
import {
  advance,
  locate,
  isMounted,
  newJump,
  resumed,
  type Jump,
  type Scene,
  type Step,
  type Target,
} from "./jump.ts";
import type { VirtualFeedAlign, VirtualFeedProps } from "./types.ts";
import { edgeWindow, windowAround, type FeedWindow } from "./window.ts";

const TAIL: Target = { kind: "tail" };

function hostOf(handle: DirectHandle | null) {
  const instance = handle === null ? undefined : instanceOfHandle(handle);
  const host = instance === undefined ? undefined : focusHostOf(instance);
  return instance === undefined || host === undefined ? undefined : { instance, host };
}

/**
 * Who else takes the feed: a scroll, a `focus()` on an element in it, the engine showing the element
 * with the focus, or a press.
 */
export type Other = ScrollRequestSource | "press";

/**
 * Scrolls the feed on its own behalf, and tells `onOther` of every scroll anyone else makes of it
 * and of a press on it, which starts the drags that scroll it. A handle from another copy of the
 * library has no host to ask here; the feed still scrolls itself.
 */
export function useOwnScroll(
  root: RefObject<DirectHandle | null>,
  onOther: (by: Other) => void,
): (row: number) => void {
  const own = useRef(false);
  useLayoutEffect(() => {
    const found = hostOf(root.current);
    if (found === undefined) return undefined;
    const { instance, host } = found;
    const stops = [
      host.subscribeScrollRequest((moves, source) => {
        if (!own.current && moves(instance.handle.node)) onOther(source);
      }),
      host.subscribePointer((event) => {
        if (event.phase === "press" && isPointerOver(root.current, event)) onOther("press");
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [root, onOther]);
  return useCallback(
    (row) => {
      own.current = true;
      root.current?.scrollTo(row);
      own.current = false;
    },
    [root],
  );
}

export interface FeedJump {
  /** Jumps to the item at `index`, or to the end of the feed when it is null. */
  readonly start: (index: number | null, align: VirtualFeedAlign) => void;
  /** Ends the jump, if any, and with it the following: someone else moved the feed. */
  readonly release: (by: Other) => void;
  /**
   * Takes the feed back to where it was after a new width rewrapped its items: to the end of item
   * `end` where it stood at its tail, else to `into` of item `first`.
   */
  readonly rewrap: (first: number, into: number, end: number | null) => void;
  /** Runs the jump on; "done" when there is none. */
  readonly run: (scene: Scene) => Step;
  /** What the jump waits for; null when there is none. */
  readonly phase: () => Jump["phase"] | null;
  /** The item the jump needs and the window lacks; null when it lacks none. */
  readonly missing: (scene: Scene) => number | null;
}

/** The one jump of a feed, or none. `following` hears whether the feed is meant to be at its tail. */
export function useJump<T>(
  root: RefObject<DirectHandle | null>,
  { items, getKey }: VirtualFeedProps<T>,
  tuning: { readonly followTail: boolean; readonly startAtTail: boolean },
  following: (follows: boolean) => void,
): FeedJump {
  const { followTail, startAtTail } = tuning;
  const [opening] = useState(() => (startAtTail ? newJump(TAIL, !followTail, undefined) : null));
  const jumpRef = useRef<Jump | null>(opening);
  const [, render] = useReducer((renders: number) => renders + 1, 0);
  const begin = (target: Target, holds: boolean): void => {
    jumpRef.current = newJump(target, holds, hostOf(root.current)?.host.focused());
  };
  const itemAt = (index: number, align: VirtualFeedAlign, into = 0): Target => {
    const item = items[index];
    const key = item === undefined ? undefined : getKey(item, index);
    return { kind: "item", index, key, align, into };
  };
  const start = useEvent((index: number | null, align: VirtualFeedAlign): void => {
    // The end of the newest item is the end of the feed.
    const end = index === null || (align === "end" && index === items.length - 1);
    following(followTail && end);
    begin(index === null || (end && followTail) ? TAIL : itemAt(index, align), end && !followTail);
    // The render that brings what else this tick changes runs the jump on, with all of it mounted.
    render();
  });
  const release = useCallback(
    (by: Other): void => {
      const under = jumpRef.current;
      if (under !== null && (by === "focus" || by === "reveal")) {
        // Showing what had the focus before the jump is no later move.
        if (hostOf(root.current)?.host.focused() === under.focused) return;
        // The end that is held is on screen, and so may the element be: if not, the engine tells.
        if (by === "focus" && under.phase === "held") return;
      }
      jumpRef.current = null;
      // A press moves nothing yet. A feed still at its end after the scroll follows it again.
      if (by !== "press" || under !== null) following(false);
    },
    [jumpRef, root, following],
  );
  const rewrap = useEvent((first: number, into: number, end: number | null): void => {
    const under = jumpRef.current;
    // One under way still wants to go where it was going.
    if (under !== null) jumpRef.current = resumed(under);
    else if (end !== null) begin(followTail ? TAIL : itemAt(end, "end"), false);
    else begin(itemAt(first, "start", into), false);
  });
  const phase = useCallback(() => jumpRef.current?.phase ?? null, [jumpRef]);
  const missing = useCallback(
    (scene: Scene): number | null => {
      const index = jumpRef.current === null ? -1 : locate(jumpRef.current, scene);
      return index < 0 || isMounted(index, scene) ? null : index;
    },
    [jumpRef],
  );
  const run = useCallback(
    (scene: Scene): Step => {
      if (jumpRef.current === null) return "done";
      const step = advance(jumpRef.current, scene);
      if (step === "done") jumpRef.current = null;
      return step;
    },
    [jumpRef],
  );
  const [controls] = useState<FeedJump>(() => ({
    start,
    release,
    rewrap,
    run,
    phase,
    missing,
  }));
  return controls;
}

/**
 * Brings the items a jump needs into the window and asks for its target, in the commit that mounts
 * them: an effect of every render, as each can be the one the jump waits for.
 */
export function useJumpMount<T>(
  jump: FeedJump,
  { items, getKey }: VirtualFeedProps<T>,
  size: number,
  scene: () => Scene,
  awaitingRef: RefObject<boolean>,
  setWin: Dispatch<SetStateAction<FeedWindow>>,
): void {
  useLayoutEffect(() => {
    if (jump.phase() !== "mount") return;
    const now = scene();
    const index = jump.missing(now);
    if (index === null) {
      jump.run(now);
      return;
    }
    awaitingRef.current = true;
    setWin(
      index === items.length - 1
        ? edgeWindow(items, getKey, size, "tail")
        : windowAround(items, getKey, index, size),
    );
  });
}
