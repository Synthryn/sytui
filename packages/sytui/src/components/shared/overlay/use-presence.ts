import { useEffect, useState } from "react";
import type { DirectKeyEvent } from "../../../direct-event-types.ts";
import { startTimer } from "../../../runtime/timers.ts";

/** Keeps a closed overlay mounted, and exiting, for `exitDuration` milliseconds. */
export function useExitPresence(
  isOpen: boolean,
  exitDuration: number,
): { readonly isPresent: boolean; readonly isExiting: boolean } {
  const [wasOpen, setWasOpen] = useState(isOpen);
  const [leaving, setLeaving] = useState(false);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    setLeaving(wasOpen && exitDuration > 0);
  }
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = startTimer(() => setLeaving(false), exitDuration);
    return () => timer.cancel();
  }, [leaving, exitDuration]);
  const isExiting = leaving && !isOpen;
  return { isPresent: isOpen || isExiting, isExiting };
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
