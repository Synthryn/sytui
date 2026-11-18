import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import {
  useTimeFieldState,
  type TimeFieldState,
  type TimePickerProps as StatelyTimeFieldProps,
  type TimeValue,
} from "react-stately/useTimeFieldState";
import {
  DateFieldFrame,
  useValidationBehavior,
  type DateFieldFrameProps,
} from "../date-field/date-field-frame.ts";
import { useRequired } from "../date-field/required-validation.ts";
import { useLocale } from "../shared/i18n.ts";
import { createSlotContext, provide, useContextProps } from "../shared/slots.ts";

export interface TimeFieldProps<T extends TimeValue>
  extends
    Pick<
      StatelyTimeFieldProps<T>,
      | "value"
      | "defaultValue"
      | "onChange"
      | "minValue"
      | "maxValue"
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
    >,
    DateFieldFrameProps {
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `TimeField`: a date picker with a time provides the props of its field. */
export const TimeFieldContext = createSlotContext<TimeFieldProps<TimeValue>, DirectHandle>();

/** The state of the nearest `TimeField`; `DateInput` and `DateSegment` read it through `DateFieldStateContext`. */
export const TimeFieldStateContext = createContext<TimeFieldState | null>(null);

/**
 * A time typed in segments: `TimeField` > `Label`, `DateInput`, `Text slot="description"` and
 * `FieldError`. The segments are the hour, minute (and second) and, in a 12-hour locale, AM/PM.
 */
export function TimeField<T extends TimeValue = TimeValue>(props: TimeFieldProps<T>): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, TimeFieldContext);
  const { locale } = useLocale();
  // Stately validates by `name` (server errors) without declaring it, so the options are not a fresh literal.
  const options = {
    value: merged.value,
    defaultValue: merged.defaultValue,
    onChange: merged.onChange,
    minValue: merged.minValue,
    maxValue: merged.maxValue,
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
    name: merged.name,
    validationBehavior: useValidationBehavior(merged.validationBehavior),
    locale,
  };
  const field = useTimeFieldState<T>(omitUndefined(options));
  const state = useRequired(field, {
    isRequired: merged.isRequired,
    validationBehavior: options.validationBehavior,
    isEmpty: field.timeValue === null,
  });
  return createElement(DateFieldFrame, {
    props: merged,
    frameRef: ref,
    state,
    formValue: state.timeValue?.toString() ?? "",
    provided: [provide(TimeFieldStateContext, state)],
  });
}
