import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import { createCalendar } from "@internationalized/date";
import type { DirectHandle } from "../../react/index.ts";
import {
  useDateRangePickerState,
  type DateRangePickerState,
  type DateRangePickerStateOptions,
  type DateValue,
} from "react-stately/useDateRangePickerState";
import { DateFieldContext, type DateFieldProps } from "../date-field/date-field.ts";
import { useRequired } from "../date-field/required-validation.ts";
import { useValidationBehavior } from "../date-field/date-field-frame.ts";
import { PickerFrame, type PickerFrameProps } from "../date-picker/picker-frame.ts";
import { useLocale } from "../shared/i18n.ts";
import { createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { RangeCalendarContext, type RangeCalendarProps } from "../range-calendar/range-calendar.ts";

export interface DateRangePickerProps<T extends DateValue>
  extends
    Pick<
      DateRangePickerStateOptions<T>,
      | "value"
      | "defaultValue"
      | "onChange"
      | "minValue"
      | "maxValue"
      | "isDateUnavailable"
      | "allowsNonContiguousRanges"
      | "placeholderValue"
      | "hourCycle"
      | "granularity"
      | "hideTimeZone"
      | "shouldForceLeadingZeros"
      | "isDisabled"
      | "isReadOnly"
      | "isRequired"
      | "isInvalid"
      | "validate"
      | "isOpen"
      | "defaultOpen"
      | "onOpenChange"
      | "shouldCloseOnSelect"
      | "pageBehavior"
      | "firstDayOfWeek"
      | "startName"
      | "endName"
    >,
    PickerFrameProps {
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `DateRangePicker`. */
export const DateRangePickerContext = createSlotContext<
  DateRangePickerProps<DateValue>,
  DirectHandle
>();

/** The state of the nearest `DateRangePicker`, for parts that read more than the contexts give. */
export const DateRangePickerStateContext = createContext<DateRangePickerState | null>(null);

/** The names of the two inputs. */
const rangeString = defineStrings<"startDate" | "endDate">({
  en: { startDate: "Start Date", endDate: "End Date" },
  de: { startDate: "Startdatum", endDate: "Enddatum" },
  ja: { startDate: "開始日", endDate: "終了日" },
  he: { startDate: "תאריך התחלה", endDate: "תאריך סיום" },
});

/**
 * A span of dates typed in two inputs or chosen from a calendar popover: `DateRangePicker` >
 * `Label`, `Group` > `DateInput slot="start"` + a separator + `DateInput slot="end"` + `Button`,
 * `Text slot="description"`, `FieldError` and `Popover` > `Dialog` > `RangeCalendar`. The button,
 * Alt+ArrowDown and Alt+ArrowUp open the popover; the second date chosen commits the range and
 * closes it, Escape closes it and focus returns to where it was. Typing past the last segment of
 * the start date moves on to the end date.
 */
export function DateRangePicker<T extends DateValue = DateValue>(
  props: DateRangePickerProps<T>,
): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, DateRangePickerContext);
  const { locale } = useLocale();
  const validationBehavior = useValidationBehavior(merged.validationBehavior);
  const options = {
    value: merged.value,
    defaultValue: merged.defaultValue,
    onChange: merged.onChange,
    minValue: merged.minValue,
    maxValue: merged.maxValue,
    isDateUnavailable: merged.isDateUnavailable,
    allowsNonContiguousRanges: merged.allowsNonContiguousRanges,
    placeholderValue: merged.placeholderValue,
    hourCycle: merged.hourCycle,
    granularity: merged.granularity,
    hideTimeZone: merged.hideTimeZone,
    shouldForceLeadingZeros: merged.shouldForceLeadingZeros,
    isDisabled: merged.isDisabled,
    isReadOnly: merged.isReadOnly,
    isRequired: merged.isRequired,
    isInvalid: merged.isInvalid,
    validate: merged.validate,
    isOpen: merged.isOpen,
    defaultOpen: merged.defaultOpen,
    onOpenChange: merged.onOpenChange,
    shouldCloseOnSelect: merged.shouldCloseOnSelect,
    startName: merged.startName,
    endName: merged.endName,
    validationBehavior,
    createCalendar,
  };
  const stately = useDateRangePickerState<T>(omitUndefined(options));
  const state = useRequired(stately, {
    isRequired: merged.isRequired,
    validationBehavior,
    isEmpty: stately.value.start === null || stately.value.end === null,
  });
  const isDisabled = merged.isDisabled === true;
  const isReadOnly = merged.isReadOnly === true;
  const shared: DateFieldProps<DateValue> = omitUndefined({
    minValue: merged.minValue,
    maxValue: merged.maxValue,
    placeholderValue: merged.placeholderValue,
    hourCycle: merged.hourCycle,
    granularity: merged.granularity,
    hideTimeZone: merged.hideTimeZone,
    shouldForceLeadingZeros: merged.shouldForceLeadingZeros,
    isDisabled,
    isReadOnly,
    isRequired: merged.isRequired,
    // The picker judges the range; each field shows its verdict and holds none of its own.
    isInvalid: state.isInvalid,
    validationBehavior: "aria",
  });
  const { dateRange } = state;
  const chosen =
    dateRange !== null && dateRange.start !== null && dateRange.end !== null
      ? { start: dateRange.start, end: dateRange.end }
      : null;
  const rangeCalendar: RangeCalendarProps<DateValue> = omitUndefined({
    autoFocus: true,
    value: chosen,
    onChange: (range: Parameters<DateRangePickerState["setDateRange"]>[0]) =>
      state.setDateRange(range),
    minValue: merged.minValue,
    maxValue: merged.maxValue,
    isDisabled,
    isReadOnly,
    isDateUnavailable: merged.isDateUnavailable,
    allowsNonContiguousRanges: merged.allowsNonContiguousRanges,
    defaultFocusedValue: chosen === null ? merged.placeholderValue : undefined,
    isInvalid: state.isInvalid,
    firstDayOfWeek: merged.firstDayOfWeek,
    pageBehavior: merged.pageBehavior,
  });
  return createElement(PickerFrame, {
    props: merged,
    frameRef: ref,
    state,
    kind: "DateRangePicker",
    isDisabled,
    isReadOnly,
    isRequired: merged.isRequired === true,
    validationBehavior,
    entries: [
      { name: merged.startName, value: state.value.start?.toString() ?? "" },
      { name: merged.endName, value: state.value.end?.toString() ?? "" },
    ],
    reset: () => {
      state.setValue(state.defaultValue ?? null);
      state.resetValidation();
    },
    provided: [
      provide(DateRangePickerStateContext, state),
      provide(DateFieldContext, {
        slots: {
          start: {
            ...shared,
            "aria-label": rangeString(locale, "startDate"),
            value: state.value.start,
            onChange: (date) => state.setDateTime("start", date),
          },
          end: {
            ...shared,
            "aria-label": rangeString(locale, "endDate"),
            value: state.value.end,
            onChange: (date) => state.setDateTime("end", date),
          },
        },
      }),
      provide(RangeCalendarContext, rangeCalendar),
    ],
  });
}
