import { createElement, useCallback, useEffect, useState, type ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { onTerminalFocusChange, terminalFocus } from "../../runtime/terminal-focus.ts";
import { awaitingProcessIdle, startInterval, type Timer } from "../../runtime/timers.ts";

const FRAME_MS = 80;
/** While the window has lost the focus only every fourth frame is drawn: about three a second. */
const BACKGROUND_DIVISOR = 4;

/** Everything that moves steps together, so one frame draws it all however many there are. */
const moving = new Set<() => void>();
let clock: Timer | undefined;
let ticks = 0;

function advanceAll(): void {
  for (const advance of moving) advance();
}

function startClock(): Timer {
  const timer = startInterval(
    () => {
      if (awaitingProcessIdle()) return;
      ticks += 1;
      if (terminalFocus() !== false || ticks % BACKGROUND_DIVISOR === 0) advanceAll();
    },
    FRAME_MS,
    { unref: true },
  );
  const off = onTerminalFocusChange((focused) => {
    if (focused) advanceAll();
  });
  return {
    cancel: () => {
      timer.cancel();
      off();
    },
  };
}

function joinClock(advance: () => void): () => void {
  moving.add(advance);
  clock ??= startClock();
  return () => {
    moving.delete(advance);
    if (moving.size > 0) return;
    clock?.cancel();
    clock = undefined;
  };
}

/**
 * A counter that advances every 80 ms while `active` and motion is allowed. Render `probe` inside
 * the moving element: only the engine knows the reduced-motion setting, so it is read from the
 * probe's width. An inactive or unmounted user, or reduced motion, runs no timer.
 */
export function useMotionFrame(active: boolean): {
  readonly frame: number;
  readonly probe: ReactElement | null;
} {
  const [frame, setFrame] = useState(0);
  const [allowed, setAllowed] = useState(false);
  const [node, setNode] = useState<DirectHandle | null>(null);
  useEffect(() => {
    if (!active || !allowed) return undefined;
    return joinClock(() => setFrame((previous) => previous + 1));
  }, [active, allowed]);
  const measure = useCallback(() => setAllowed((node?.getRect()?.width ?? 0) > 0), [node]);
  // Every prop is this file's own, so none needs filtering.
  const probe = active
    ? createElement("div", {
        key: "motion",
        ref: setNode,
        "aria-hidden": true,
        className: "absolute w-[1ch] h-[1px] pointer-events-none motion-reduce:w-0",
        onLayoutChange: measure,
      })
    : null;
  return { frame, probe };
}
