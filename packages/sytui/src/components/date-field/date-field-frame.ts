import { createElement, useLayoutEffect, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "@sytui/react";
import type { DateFieldState } from "react-stately/useDateFieldState";
import { focusFirst } from "../../direct-focus.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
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
  /** Focuses the first segment when the field mounts. */
  autoFocus?: boolean | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "aria-describedby"?: string | undefined;
}

export const DATE_FIELD_CLASS_NAME = "flex-col";

export interface DateFieldFrameInput {
  props: DateFieldFrameProps;
  frameRef: Ref<DirectHandle> | undefined;
  state: DateFieldState;
  /** Contexts beside `DateFieldStateContext` that carry the state (`TimeFieldStateContext`). */
  provided?: readonly ProvidedValue[];
}

/**
 * The element of a date or time field: a named `group` around its `Label`, `DateInput`, description
 * and `FieldError`, which give the segments the state. A `Label` press focuses the first segment.
 */
export function DateFieldFrame(input: DateFieldFrameInput): ReactElement {
  const { props, frameRef, state, provided = [] } = input;
  const { isDisabled, isInvalid } = state;
  const group = useFieldGroup({ ...props, isDisabled, isInvalid, ref: frameRef });
  useLayoutEffect(() => {
    if (props.autoFocus === true && !isDisabled && group.root.current !== null)
      focusFirst(group.root.current);
    // Focus on mount only; a later change of the prop does not steal focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
      "view",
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
