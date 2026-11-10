import { createContext, useContext } from "react";
import type { DateFieldState } from "react-stately/useDateFieldState";
import type { FocusManager } from "../shared/focus-scope.ts";

/** The state of the nearest `DateField` or `TimeField`: what `DateInput` and `DateSegment` read. */
export const DateFieldStateContext = createContext<DateFieldState | null>(null);

/** Moves focus between the segments of a `DateInput`; the segments of other inputs are not reached. */
export const DateInputFocusContext = createContext<FocusManager | null>(null);

/** The state of the field around `part`; throws a readable error outside one. */
export function useDateFieldStateOf(part: string): DateFieldState {
  const state = useContext(DateFieldStateContext);
  if (state === null) throw new Error(`${part} must be rendered inside a DateField or TimeField`);
  return state;
}
