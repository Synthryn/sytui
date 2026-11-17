import { FIELD_STACK } from "../shared/spacing.ts";
import {
  createElement,
  useContext,
  useLayoutEffect,
  type ReactElement,
  type Ref,
  useEffectEvent,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { DateFieldState } from "react-stately/useDateFieldState";
import { focusFirst } from "../../direct-focus.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { FormStateContext, useFormField, type ValidationBehavior } from "../form/form-context.ts";
import { useFieldGroup } from "../shared/field-group.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { provide, Provider, type ProvidedValue } from "../shared/slots.ts";
import { DateFieldStateContext } from "./date-field-shared.ts";

export interface DateFieldRenderProps extends RenderValues {
  isFocusWithin: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  isInvalid: boolean;
}

/** The props `DateField` and `TimeField` share once their state is built. */
export interface DateFieldFrameProps extends RenderProps<DateFieldRenderProps> {
  id?: string | undefined;
  /** The key of the field's value in the data of an enclosing `Form`, and of its server errors. */
  name?: string | undefined;
  /**
   * `"native"` (the default, or the `Form`'s) holds an out-of-range or unavailable value back until
   * the user leaves the field or the form submits, and blocks the submit; `"aria"` shows it live.
   */
  validationBehavior?: ValidationBehavior | undefined;
  /** Focuses the first segment when the field mounts. */
  autoFocus?: boolean | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "aria-describedby"?: string | undefined;
}

/** The behaviour of a field: its own prop, else its `Form`'s, else `"native"` (as every field). */
export function useValidationBehavior(prop: ValidationBehavior | undefined): ValidationBehavior {
  const form = useContext(FormStateContext);
  return prop ?? form?.validationBehavior ?? "native";
}

export const DATE_FIELD_CLASS_NAME = FIELD_STACK;

export interface DateFieldFrameInput {
  props: DateFieldFrameProps;
  frameRef: Ref<DirectHandle> | undefined;
  state: DateFieldState;
  /** What the field submits to an enclosing `Form`: the value as ISO text, `""` when unset. */
  formValue: string;
  /** Contexts beside `DateFieldStateContext` that carry the state (`TimeFieldStateContext`). */
  provided?: readonly ProvidedValue[];
}

/**
 * The element of a date or time field: a named `group` around its `Label`, `DateInput`, description
 * and `FieldError`, which give the segments the state. A `Label` press focuses the first segment.
 */
export function DateFieldFrame(input: DateFieldFrameInput): ReactElement {
  const { props, frameRef, state, formValue, provided = [] } = input;
  const { isDisabled, isInvalid } = state;
  const group = useFieldGroup({ ...props, isDisabled, isInvalid, ref: frameRef });
  const autoFocus = useEffectEvent(() => {
    if (props.autoFocus === true && !isDisabled && group.root.current !== null)
      focusFirst(group.root.current);
  });
  // Focus on mount only; a later change of the prop does not steal focus.
  useLayoutEffect(() => autoFocus(), []);
  useFormField(useContext(FormStateContext), {
    name: props.name,
    validationBehavior: useValidationBehavior(props.validationBehavior),
    value: () => formValue,
    commit: () => {
      state.commitValidation();
      return state.realtimeValidation;
    },
    reset: () => {
      state.setValue(state.defaultValue ?? null);
      state.resetValidation();
    },
    focus: () => {
      if (group.root.current !== null) focusFirst(group.root.current);
    },
  });
  const values: DateFieldRenderProps = {
    isFocusWithin: group.isFocusWithin,
    isDisabled,
    isReadOnly: state.isReadOnly,
    isRequired: state.isRequired,
    isInvalid,
  };
  const resolved = useRenderProps({ ...props, values, defaultClassName: DATE_FIELD_CLASS_NAME });
  return createElement(Provider, {
    values: [
      ...group.provided,
      provide(FieldErrorContext, {
        isInvalid,
        validationErrors: state.displayValidation.validationErrors,
      }),
      provide(DateFieldStateContext, state),
      ...provided,
    ],
    children: createElement(
      "div",
      toIntrinsicProps({
        ...(props.id === undefined ? {} : { id: props.id }),
        ...group.hostProps,
        ...resolved,
        ...(isInvalid ? { isInvalid: true } : {}),
        ...(isDisabled ? { isDisabled: true } : {}),
        role: "group",
      }),
    ),
  });
}
