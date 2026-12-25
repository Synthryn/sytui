import { createElement, useCallback, useEffect, useState, type ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { startInterval } from "../../runtime/timers.ts";

const FRAME_MS = 80;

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
    const timer =
      active && moving
        ? startInterval(() => setFrame((previous) => previous + 1), FRAME_MS, { unref: true })
        : null;
    return () => timer?.cancel();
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
