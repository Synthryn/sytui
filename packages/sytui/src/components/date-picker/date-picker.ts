import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import { createCalendar } from "@internationalized/date";
import type { DirectHandle } from "../../react/index.ts";
import {
  useDatePickerState,
  type DatePickerState,
  type DatePickerStateOptions,
  type DateValue,
} from "react-stately/useDatePickerState";
import { CalendarContext, type CalendarProps } from "../calendar/calendar.ts";
import { DateFieldContext, type DateFieldProps } from "../date-field/date-field.ts";
import { useValidationBehavior } from "../date-field/date-field-frame.ts";
import { useRequired } from "../date-field/required-validation.ts";
import { createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { PickerFrame, type PickerFrameProps } from "./picker-frame.ts";

export interface DatePickerProps<T extends DateValue>
  extends
    Pick<
      DatePickerStateOptions<T>,
      | "value"
      | "defaultValue"
      | "onChange"
      | "minValue"
      | "maxValue"
      | "isDateUnavailable"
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
    >,
    PickerFrameProps {
  /** The key of the value (ISO text) in the data of an enclosing `Form`, and of its server errors. */
  name?: string | undefined;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `DatePicker`. */
export const DatePickerContext = createSlotContext<DatePickerProps<DateValue>, DirectHandle>();

/** The state of the nearest `DatePicker`, for parts that read more than the contexts give. */
export const DatePickerStateContext = createContext<DatePickerState | null>(null);

/**
 * A date (and optionally time) typed in segments or chosen from a calendar popover: `DatePicker` >
 * `Label`, `Group` > `DateInput` + `Button`, `Text slot="description"`, `FieldError` and `Popover`
 * > `Dialog` > `Calendar`. The button, Alt+ArrowDown and Alt+ArrowUp open the popover; choosing a
 * date commits it and closes the popover, Escape closes it and focus returns to where it was. A
 * `granularity` of `"hour"`, `"minute"` or `"second"` adds time segments to the input.
 */
export function DatePicker<T extends DateValue = DateValue>(
  props: DatePickerProps<T>,
): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, DatePickerContext);
  const validationBehavior = useValidationBehavior(merged.validationBehavior);
  // Stately validates by `name` (server errors) without declaring it, so the options are not a fresh literal.
  const options = {
    value: merged.value,
    defaultValue: merged.defaultValue,
    onChange: merged.onChange,
    minValue: merged.minValue,
    maxValue: merged.maxValue,
    isDateUnavailable: merged.isDateUnavailable,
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
    name: merged.name,
    validationBehavior,
    createCalendar,
  };
  const stately = useDatePickerState<T>(omitUndefined(options));
  const state = useRequired(stately, {
    isRequired: merged.isRequired,
    validationBehavior,
    isEmpty: stately.value === null,
  });
  const isDisabled = merged.isDisabled === true;
  const isReadOnly = merged.isReadOnly === true;
  const field: DateFieldProps<DateValue> = omitUndefined({
    value: state.value,
    onChange: (value: DateValue | null) => state.setValue(value),
    minValue: merged.minValue,
    maxValue: merged.maxValue,
    isDateUnavailable: merged.isDateUnavailable,
    placeholderValue: merged.placeholderValue,
    hourCycle: merged.hourCycle,
    granularity: merged.granularity,
    hideTimeZone: merged.hideTimeZone,
    shouldForceLeadingZeros: merged.shouldForceLeadingZeros,
    isDisabled,
    isReadOnly,
    isRequired: merged.isRequired,
    // The picker judges the value; the field shows its verdict and holds none of its own.
    isInvalid: state.isInvalid,
    validationBehavior: "aria",
  });
  const calendar: CalendarProps<DateValue> = omitUndefined({
    autoFocus: true,
    value: state.dateValue,
    onChange: (value: DateValue) => state.setDateValue(value),
    minValue: merged.minValue,
    maxValue: merged.maxValue,
    isDisabled,
    isReadOnly,
    isDateUnavailable: merged.isDateUnavailable,
    defaultFocusedValue: state.dateValue === null ? merged.placeholderValue : undefined,
    isInvalid: state.isInvalid,
    firstDayOfWeek: merged.firstDayOfWeek,
    pageBehavior: merged.pageBehavior,
  });
  return createElement(PickerFrame, {
    props: merged,
    frameRef: ref,
    state,
    kind: "DatePicker",
    isDisabled,
    isReadOnly,
    isRequired: merged.isRequired === true,
    validationBehavior,
    entries: [
      { name: merged.name, value: state.value?.toString() ?? "" },
      { name: undefined, value: "" },
    ],
    reset: () => {
      state.setValue(state.defaultValue ?? null);
      state.resetValidation();
    },
    provided: [
      provide(DatePickerStateContext, state),
      provide(DateFieldContext, field),
      provide(CalendarContext, calendar),
    ],
  });
}
