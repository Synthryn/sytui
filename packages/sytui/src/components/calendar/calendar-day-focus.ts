import { useCallback, useRef } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { focusAtMount, focusedAheadOfView } from "../../react/direct/public-instance.ts";

/**
 * Gives a day the focus and scrolls it into view, in a popup lower than the calendar too. The day a
 * calendar with `autoFocus` starts on takes it as it mounts, which takes no reader of a feed along.
 */
export function useDayFocus(autoFocus: boolean): (day: DirectHandle | null) => void {
  const mounting = useRef(autoFocus);
  const first = useRef<DirectHandle | null>(null);
  return useCallback((day) => {
    if (day === null) return;
    // The first day asks again while the host has not placed it yet.
    first.current ??= day;
    if (first.current !== day) mounting.current = false;
    if (mounting.current) focusAtMount(day);
    else day.focus();
    if (!focusedAheadOfView(day)) day.scrollIntoView({ block: "nearest" });
  }, []);
}
