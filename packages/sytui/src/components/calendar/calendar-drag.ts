import type { CalendarDate } from "@internationalized/date";
import { useRef } from "react";
import { focusHostOf, instanceOfHandle, type DirectHandle } from "../../react/index.ts";
import { useEvent } from "../shared/utils.ts";
import type { AnyCalendarState, CalendarParts } from "./calendar-shared.ts";

/**
 * Selects a range by dragging over its days. The release is read from the host, not from the
 * pressed day, because the focus follows the pointer and ends that day's press.
 */
export function useRangeDrag(state: AnyCalendarState): Pick<CalendarParts, "beginDrag" | "dragTo"> {
  const drag = useRef<{ readonly from: CalendarDate; to: CalendarDate; moved: boolean } | null>(
    null,
  );
  const finish = useEvent((): void => {
    const dragged = drag.current;
    drag.current = null;
    if (dragged?.moved !== true || !("selectDate" in state)) return;
    state.selectDate(dragged.to);
    state.setFocusedDate(dragged.to);
  });
  const beginDrag = useEvent((date: CalendarDate, target: DirectHandle): void => {
    const instance = instanceOfHandle(target);
    const host = instance === undefined ? undefined : focusHostOf(instance);
    if (host === undefined || !("highlightDate" in state) || state.anchorDate !== null) return;
    drag.current = { from: date, to: date, moved: false };
    const stop = host.subscribePointer((event) => {
      if (event.phase !== "release" && event.phase !== "cancel") return;
      stop();
      finish();
    });
  });
  const dragTo = useEvent((date: CalendarDate): boolean => {
    const dragged = drag.current;
    if (dragged === null || !("highlightDate" in state)) return false;
    // The press becomes a range only once it reaches another day, so a click stays a click.
    if (!dragged.moved && date.compare(dragged.from) === 0) return true;
    dragged.moved = true;
    dragged.to = date;
    if (state.anchorDate === null) state.selectDate(dragged.from);
    state.setFocusedDate(date);
    return true;
  });
  return { beginDrag, dragTo };
}
