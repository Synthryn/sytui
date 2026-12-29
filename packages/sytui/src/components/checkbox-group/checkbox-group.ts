import { focusFirst } from "../../direct-focus.ts";
import type { ValidationBehavior } from "../form/form-context.ts";
import { useValueField } from "../form/use-value-field.ts";
import { createElement, type ReactElement, type Ref } from "react";
import { useCheckboxGroupState } from "../shared/lazy-stately.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import type { DirectHandle } from "../../react/index.ts";
import { CheckboxGroupStateContext } from "../checkbox/checkbox.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { useFieldGroup } from "../shared/field-group.ts";

export interface CheckboxGroupRenderProps extends RenderValues {
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  isInvalid: boolean;
  isFocusWithin: boolean;
}

export interface CheckboxGroupProps extends RenderProps<CheckboxGroupRenderProps> {
  id?: string;
  /** The values of the selected checkboxes. */
  value?: readonly string[];
  defaultValue?: readonly string[];
  onChange?: (value: string[]) => void;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** The key of the value in the data of a `Form`. */
  name?: string;
  validationBehavior?: ValidationBehavior;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const CheckboxGroupContext = createSlotContext<CheckboxGroupProps, DirectHandle>();

const CHECKBOX_GROUP_CLASS_NAME = `${FIELD_STACK} gap-2 w-fit`;

/**
 * Owns the selection of the `Checkbox`es inside it. Named by its `Label` (or `aria-label`);
 * its description `Text` and `FieldError` describe it.
 */
export function CheckboxGroup(props: CheckboxGroupProps): ReactElement {
  const [merged, ref] = useContextProps(props, CheckboxGroupContext);
  const isDisabled = merged.isDisabled === true;
  const isReadOnly = merged.isReadOnly === true;
  const isRequired = merged.isRequired === true;
  const state = useCheckboxGroupState({
    isDisabled,
    isReadOnly,
    isRequired,
    ...(merged.isInvalid === undefined ? {} : { isInvalid: merged.isInvalid }),
    ...(merged.value === undefined ? {} : { value: [...merged.value] }),
    ...(merged.defaultValue === undefined ? {} : { defaultValue: [...merged.defaultValue] }),
    ...(merged.onChange === undefined ? {} : { onChange: merged.onChange }),
  });
  const validity = useValueField({
    name: merged.name,
    validationBehavior: merged.validationBehavior,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid: merged.isInvalid,
    value: state.value.length === 0 ? undefined : state.value,
    reset: () => {
      if (merged.value === undefined) state.setValue([...(merged.defaultValue ?? [])]);
    },
    focus: () => {
      if (group.root.current !== null) focusFirst(group.root.current);
    },
    element: () => group.root.current,
  });
  const isInvalid = state.isInvalid || validity.isInvalid;
  const { validationErrors } = validity;
  const group = useFieldGroup({ ...merged, isDisabled, isInvalid, validationErrors, ref });
  const values: CheckboxGroupRenderProps = {
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid,
    isFocusWithin: group.isFocusWithin,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: CHECKBOX_GROUP_CLASS_NAME,
  });
  return createElement(
    Provider,
    { values: [...group.provided, provide(CheckboxGroupStateContext, state)] },
    createElement(
      "div",
      toIntrinsicProps({
        id: merged.id,
        role: "group",
        ...group.hostProps,
        ...resolved,
        ...(isInvalid ? { isInvalid: true } : {}),
        ...(isDisabled ? { isDisabled: true } : {}),
      }),
    ),
  );
}
