import { omitUndefined } from "../../runtime/optional.ts";
import { createElement, type ReactElement, type Ref } from "react";
import { createCalendar } from "@internationalized/date";
import type { DirectHandle } from "../../react/index.ts";
import {
  useDateFieldState,
  type DateFieldProps as StatelyDateFieldProps,
  type DateFieldState,
  type DateValue,
} from "react-stately/useDateFieldState";
import { useLocale } from "../shared/i18n.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import {
  DateFieldFrame,
  useValidationBehavior,
  type DateFieldFrameProps,
} from "./date-field-frame.ts";
import { useRequired } from "./required-validation.ts";

export interface DateFieldProps<T extends DateValue>
  extends
    Pick<
      StatelyDateFieldProps<T>,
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
    >,
    DateFieldFrameProps {
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `DateField`: a date picker provides the props of its field. */
export const DateFieldContext = createSlotContext<DateFieldProps<DateValue>, DirectHandle>();

/**
 * The React Stately state of a date field from its props: `DateField`'s own, or the ones a date
 * picker provides through `DateFieldContext` to a bare `DateInput`.
 */
export function useDateFieldOf<T extends DateValue>(merged: DateFieldProps<T>): DateFieldState {
  const { locale } = useLocale();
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
    name: merged.name,
    validationBehavior: useValidationBehavior(merged.validationBehavior),
    locale,
    createCalendar,
  };
  return useDateFieldState<T>(omitUndefined(options));
}

/**
 * A date (and optionally time) typed in segments: `DateField` > `Label`, `DateInput`,
 * `Text slot="description"` and `FieldError`. React Stately owns the segments, the value and the
 * locale's calendar system and field order; each segment is edited with digits and the arrow keys.
 */
export function DateField<T extends DateValue = DateValue>(props: DateFieldProps<T>): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, DateFieldContext);
  const behavior = useValidationBehavior(merged.validationBehavior);
  const field = useDateFieldOf<T>(merged);
  const state = useRequired(field, {
    isRequired: merged.isRequired,
    validationBehavior: behavior,
    isEmpty: field.value === null,
  });
  return createElement(DateFieldFrame, {
    props: merged,
    frameRef: ref,
    state,
    formValue: state.value?.toString() ?? "",
  });
}
