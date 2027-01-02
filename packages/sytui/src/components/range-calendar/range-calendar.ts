import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import type { DateDuration } from "@internationalized/date";
import type { DirectHandle } from "../../react/index.ts";
import type { DateValue, PageBehavior } from "react-stately/useCalendarState";
import {
  useRangeCalendarState,
  type RangeCalendarProps as StatelyRangeCalendarProps,
  type RangeCalendarState,
  createCalendar,
} from "../shared/lazy-stately.ts";
import { CalendarFrame, type CalendarFrameProps } from "../calendar/calendar-frame.ts";
import { useLocale } from "../shared/i18n.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface RangeCalendarProps<T extends DateValue>
  extends
    Omit<StatelyRangeCalendarProps<T>, "validationState" | "errorMessage" | "firstDayOfWeek">,
    CalendarFrameProps {
  /** How many days or months show at once (`{ months: 2 }`); every month needs a `CalendarGrid` with its `offset`. */
  visibleDuration?: DateDuration;
  pageBehavior?: PageBehavior;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `RangeCalendar`: a date range picker's popover provides the props of its calendar. */
export const RangeCalendarContext = createSlotContext<
  RangeCalendarProps<DateValue>,
  DirectHandle
>();

/** The state of the nearest `RangeCalendar`. */
export const RangeCalendarStateContext = createContext<RangeCalendarState | null>(null);

/**
 * A calendar that selects a span of dates: the first press (or Enter) anchors the range and the
 * second ends it; moving the focus or hovering shows the span in between, Escape drops the anchor.
 * Built from the same parts as `Calendar`.
 */
export function RangeCalendar<T extends DateValue = DateValue>(
  props: RangeCalendarProps<T>,
): ReactElement {
  const [merged, ref] = useContextProps(props, RangeCalendarContext);
  const { locale, direction } = useLocale();
  const state = useRangeCalendarState<T>(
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
      allowsNonContiguousRanges: merged.allowsNonContiguousRanges,
      visibleDuration: merged.visibleDuration,
      pageBehavior: merged.pageBehavior,
      firstDayOfWeek: merged.firstDayOfWeek,
      selectionAlignment: merged.selectionAlignment,
      weeksInMonth: merged.weeksInMonth,
      locale,
      createCalendar,
    }),
  );
  return createElement(CalendarFrame<RangeCalendarState>, {
    props: merged,
    autoFocus: merged.autoFocus === true,
    frameRef: ref,
    state,
    stateContext: RangeCalendarStateContext,
    locale,
    direction,
  });
}
