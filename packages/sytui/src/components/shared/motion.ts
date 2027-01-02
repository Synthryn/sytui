import {
  createElement,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactElement,
} from "react";
import { FocusHostContext } from "../../direct-focus.ts";
import type { DirectHandle } from "../../react/index.ts";
import type { TerminalFocus } from "../../runtime/terminal-focus.ts";
import { awaitingProcessIdle, startInterval, type Timer } from "../../runtime/timers.ts";

const FRAME_MS = 80;
/** While the window has lost the focus only every fourth frame is drawn: about three a second. */
const BACKGROUND_DIVISOR = 4;

/** Everything that moves, with the focus of its app's window, steps together: one frame draws it all however many there are. */
const moving = new Map<() => void, TerminalFocus | undefined>();
let clock: Timer | undefined;
let ticks = 0;
let holds = 0;
let stepOwed = false;

function startClock(): Timer {
  return startInterval(step, FRAME_MS, { unref: true });
}

function step(): void {
  if (awaitingProcessIdle()) return;
  if (holds > 0) {
    stepOwed = true;
    return;
  }
  ticks += 1;
  const everyone = ticks % BACKGROUND_DIVISOR === 0;
  for (const [advance, focus] of moving) {
    if (everyone || focus?.focused !== false) advance();
  }
}

/**
 * Keeps everything that moves in its place until the returned call, which makes one step if any
 * fell due meanwhile: a wait for what an event caused must not take a spinner's frames for it.
 */
export function holdMotion(): () => void {
  holds += 1;
  return () => {
    holds -= 1;
    if (holds > 0 || !stepOwed) return;
    stepOwed = false;
    step();
  };
}

function joinClock(advance: () => void, focus: TerminalFocus | undefined): () => void {
  moving.set(advance, focus);
  const off = focus?.onChange((focused) => {
    if (focused) advance();
  });
  clock ??= startClock();
  return () => {
    off?.();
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
  const focus = useContext(FocusHostContext)?.terminalFocus;
  const [allowed, setAllowed] = useState(false);
  const [node, setNode] = useState<DirectHandle | null>(null);
  useEffect(() => {
    if (!active || !allowed) return undefined;
    return joinClock(() => setFrame((previous) => previous + 1), focus);
  }, [active, allowed, focus]);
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
