import { useCallback, useEffect, useState } from "react";
import type { DirectKeyEvent } from "../../../direct-event-types.ts";
import { startTimer } from "../../../runtime/timers.ts";

/** How a closed overlay leaves: after milliseconds, or when its panel says its transition is over. */
export type ExitAfter = number | "transition";

/** Keeps a closed overlay mounted, and exiting, until `exit` is over or `finishExit` is called. */
export function useExitPresence(
  isOpen: boolean,
  exit: ExitAfter,
): {
  readonly isPresent: boolean;
  readonly isExiting: boolean;
  readonly finishExit: () => void;
} {
  const [wasOpen, setWasOpen] = useState(isOpen);
  const [leaving, setLeaving] = useState(false);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    setLeaving(wasOpen && exit !== 0);
  }
  useEffect(() => {
    if (!leaving || exit === "transition") return undefined;
    const timer = startTimer(() => setLeaving(false), exit);
    return () => timer.cancel();
  }, [leaving, exit]);
  const finishExit = useCallback(() => setLeaving(false), []);
  const isExiting = leaving && !isOpen;
  return { isPresent: isOpen || isExiting, isExiting, finishExit };
}

/** True for the first turn after mounting, to start an enter transition from. */
export function useEntering(): boolean {
  const [isEntering, setEntering] = useState(true);
  useEffect(() => {
    const timer = startTimer(() => setEntering(false), 0);
    return () => timer.cancel();
  }, []);
  return isEntering;
}

/** A panel on its way out takes no more keys: Enter would press a button that has closed. */
export function swallowKey(event: DirectKeyEvent): void {
  event.preventDefault();
  event.stopPropagation();
}
