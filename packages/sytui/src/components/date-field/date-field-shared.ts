import { createContext, useContext } from "react";
import type { DateFieldState, DateSegmentType } from "react-stately/useDateFieldState";
import type { FocusManager } from "../shared/focus-scope.ts";

import type { DirectHandle } from "../../react/index.ts";

/** Tells a date picker that one of its inputs was edited, also where its value stayed empty. */
export const DateInputEditedContext = createContext<(() => void) | null>(null);

/** Keeps the part of a `DateField` or `TimeField` that held focus last: what its steppers act on. */
export const DateStepTargetContext = createContext<
  ((type: DateSegmentType, handle: DirectHandle) => void) | null
>(null);

/** The state of the nearest `DateField` or `TimeField`: what `DateInput` and `DateSegment` read. */
export const DateFieldStateContext = createContext<DateFieldState | null>(null);

/** Moves focus between the segments of a `DateInput`; the segments of other inputs are not reached. */
export const DateInputFocusContext = createContext<FocusManager | null>(null);

/** Set by a `DateInput` drawn as a filled small field on cells; `within` while it holds focus. */
export const FilledDateInputContext = createContext<{ readonly within: boolean } | null>(null);

/**
 * Moves focus between the segments of every input of a date picker (a range picker has two), so
 * typing or arrowing past the last segment of the start date lands on the end date. A `DateInput`
 * outside a picker moves between its own segments only.
 */
export const DateInputPeersContext = createContext<FocusManager | null>(null);

export function useDateFieldStateOf(part: string): DateFieldState {
  const state = useContext(DateFieldStateContext);
  if (state === null) throw new Error(`${part} must be rendered inside a DateField or TimeField`);
  return state;
}
