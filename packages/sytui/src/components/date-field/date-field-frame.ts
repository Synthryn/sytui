import * as React from "react";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { useLocale } from "../shared/i18n.ts";
import { useStepperRepeat, type StepperRepeat } from "../shared/stepper-repeat.ts";
import { dateString } from "./date-strings.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import {
  createElement,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { DateFieldState, DateSegmentType } from "react-stately/useDateFieldState";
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
import { DEFAULT_SLOT, provide, Provider, type ProvidedValue } from "../shared/slots.ts";
import { useRecommitOnEdit } from "./required-validation.ts";
import { DateFieldStateContext, DateStepTargetContext } from "./date-field-shared.ts";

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

export function useValidationBehavior(prop: ValidationBehavior | undefined): ValidationBehavior {
  const form = useContext(FormStateContext);
  return prop ?? form?.validationBehavior ?? "native";
}

const DATE_FIELD_CLASS_NAME = FIELD_STACK;

/**
 * The `Button slot="increment"` and `slot="decrement"` of a field: they step the part that held
 * focus last (at first the first editable one) and give it the focus back.
 */
function useDateSteppers(state: DateFieldState, root: { readonly current: DirectHandle | null }) {
  const { locale } = useLocale();
  const target = useRef<{ type: DateSegmentType; handle: DirectHandle } | null>(null);
  const keep = React.useCallback((type: DateSegmentType, handle: DirectHandle) => {
    target.current = { type, handle };
  }, []);
  const isDisabled = state.isDisabled || state.isReadOnly;
  const step = (up: boolean): void => {
    const held = target.current;
    const type = held?.type ?? state.segments.find((segment) => segment.isEditable)?.type;
    if (type === undefined) return;
    if (up) state.increment(type);
    else state.decrement(type);
    if (held !== null) held.handle.focus();
    else if (root.current !== null) focusFirst(root.current);
  };
  const increase = useStepperRepeat({ step: () => step(true), isDisabled });
  const decrease = useStepperRepeat({ step: () => step(false), isDisabled });
  const button = (repeat: StepperRepeat, label: string, glyph: string): ButtonProps => ({
    ...repeat,
    variant: "quiet",
    className: "self-center text-inherit",
    size: "small",
    "aria-label": label,
    children: glyph,
    isDisabled,
    excludeFromTabOrder: true,
  });
  return {
    keep,
    buttons: {
      slots: {
        [DEFAULT_SLOT]: {},
        increment: button(increase, dateString(locale, "increase"), "+"),
        decrement: button(decrease, dateString(locale, "decrease"), "-"),
      },
    },
  };
}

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
 * and `FieldError`, which give the segments the state. Optional `Button`s with `slot="increment"`
 * and `slot="decrement"` step the focused segment. A `Label` press focuses the first segment.
 */
export function DateFieldFrame(input: DateFieldFrameInput): ReactElement {
  const { props, frameRef, state, formValue, provided = [] } = input;
  const { isDisabled, isInvalid } = state;
  const group = useFieldGroup({ ...props, isDisabled, isInvalid, ref: frameRef });
  const autoFocus = React.useEffectEvent(() => {
    if (props.autoFocus === true && !isDisabled && group.root.current !== null)
      focusFirst(group.root.current);
  });
  // Focus on mount only; a later change of the prop does not steal focus.
  useLayoutEffect(() => autoFocus(), []);
  const steppers = useDateSteppers(state, group.root);
  useRecommitOnEdit(state, formValue);
  useFormField(useContext(FormStateContext), {
    name: props.name,
    isDisabled,
    isReadOnly: state.isReadOnly,
    validationBehavior: useValidationBehavior(props.validationBehavior),
    value: () => formValue,
    commit: () => {
      // An error already shown stays: a submit did not fix it (a server error clears on an edit).
      if (!state.displayValidation.isInvalid) state.commitValidation();
      return state.realtimeValidation;
    },
    reset: () => {
      state.setValue(state.defaultValue ?? null);
      state.resetValidation();
    },
    settle: () => state.resetValidation(),
    focus: () => {
      if (group.root.current !== null) focusFirst(group.root.current);
    },
    element: () => group.root.current,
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
      provide(DateStepTargetContext, steppers.keep),
      provide(ButtonContext, steppers.buttons),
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
