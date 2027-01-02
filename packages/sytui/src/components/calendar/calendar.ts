import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import type { DateDuration } from "@internationalized/date";
import type { DirectHandle } from "../../react/index.ts";
import {
  useCalendarState,
  type CalendarProps as StatelyCalendarProps,
  type CalendarState,
  type DateValue,
  type PageBehavior,
  createCalendar,
} from "../shared/lazy-stately.ts";
import { useLocale } from "../shared/i18n.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { CalendarFrame, type CalendarFrameProps } from "./calendar-frame.ts";

export interface CalendarProps<T extends DateValue>
  extends
    Omit<
      StatelyCalendarProps<T>,
      "selectionMode" | "validationState" | "errorMessage" | "firstDayOfWeek"
    >,
    CalendarFrameProps {
  /** How many days or months show at once (`{ months: 2 }`); every month needs a `CalendarGrid` with its `offset`. */
  visibleDuration?: DateDuration;
  pageBehavior?: PageBehavior;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Calendar`: a date picker's popover provides the props of its calendar. */
export const CalendarContext = createSlotContext<CalendarProps<DateValue>, DirectHandle>();

/** The state of the nearest `Calendar`, for parts that read more than the grid parts give. */
export const CalendarStateContext = createContext<CalendarState | null>(null);

/**
 * A month of days to pick one from: `Calendar` > `Button slot="previous"`, `Heading`,
 * `Button slot="next"` and `CalendarGrid` > `CalendarGridHeader` + `CalendarGridBody`. React Stately
 * owns the dates, the locale's calendar system and the paging; the arrow keys move the focused date.
 */
export function Calendar<T extends DateValue = DateValue>(props: CalendarProps<T>): ReactElement {
  const [merged, ref] = useContextProps(props, CalendarContext);
  const { locale, direction } = useLocale();
  const state = useCalendarState<T>(
    omitUndefined({
      value: merged.value,
      defaultValue: merged.defaultValue,
      onChange: merged.onChange,
      minValue: merged.minValue,
      maxValue: merged.maxValue,
      isDisabled: merged.isDisabled,
      isReadOnly: merged.isReadOnly,
      autoFocus: merged.autoFocus,
      focusedValue: merged.focusedValue,
      defaultFocusedValue: merged.defaultFocusedValue,
      onFocusChange: merged.onFocusChange,
      isInvalid: merged.isInvalid,
      isDateUnavailable: merged.isDateUnavailable,
      visibleDuration: merged.visibleDuration,
      pageBehavior: merged.pageBehavior,
      firstDayOfWeek: merged.firstDayOfWeek,
      selectionAlignment: merged.selectionAlignment,
      weeksInMonth: merged.weeksInMonth,
      locale,
      createCalendar,
    }),
  );
  return createElement(CalendarFrame<CalendarState>, {
    props: merged,
    autoFocus: merged.autoFocus === true,
    frameRef: ref,
    state,
    stateContext: CalendarStateContext,
    locale,
    direction,
  });
}
