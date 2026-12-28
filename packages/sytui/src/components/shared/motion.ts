import { createElement, useCallback, useEffect, useState, type ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { onTerminalFocusChange, terminalFocus } from "../../runtime/terminal-focus.ts";
import { awaitingProcessIdle, startInterval } from "../../runtime/timers.ts";

const FRAME_MS = 80;
/** While the window has lost the focus only every fourth frame is drawn: about three a second. */
const BACKGROUND_DIVISOR = 4;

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
  const [moving, setMoving] = useState(false);
  const [node, setNode] = useState<DirectHandle | null>(null);
  useEffect(() => {
    if (!active || !moving) return undefined;
    let ticks = 0;
    const advance = (): void => setFrame((previous) => previous + 1);
    const timer = startInterval(
      () => {
        if (awaitingProcessIdle()) return;
        ticks += 1;
        if (terminalFocus() !== false || ticks % BACKGROUND_DIVISOR === 0) advance();
      },
      FRAME_MS,
      { unref: true },
    );
    const off = onTerminalFocusChange((focused) => {
      if (focused) advance();
    });
    return () => {
      timer.cancel();
      off();
    };
  }, [active, moving]);
  const measure = useCallback(() => setMoving((node?.getRect()?.width ?? 0) > 0), [node]);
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
