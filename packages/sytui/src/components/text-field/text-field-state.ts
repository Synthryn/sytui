import { useContext, useRef } from "react";
import { useControlledState } from "react-stately/useControlledState";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
import { useEvent } from "../shared/utils.ts";
import { useFormValidationState, type ValidationResult } from "../form/form-validation.ts";
import {
  FormStateContext,
  useFormField,
  type FormStateValue,
  type ValidationBehavior,
} from "../form/form-context.ts";

export interface TextFieldStateProps {
  value?: string | undefined;
  defaultValue?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  isDisabled?: boolean | undefined;
  isReadOnly?: boolean | undefined;
  isRequired?: boolean | undefined;
  isInvalid?: boolean | undefined;
  validate?: ((value: string) => ValidationResult) | undefined;
  validationBehavior?: ValidationBehavior | undefined;
  name?: string | undefined;
  focus: () => void;
}

/** What a browser says about a required empty field. */
const VALUE_MISSING = {
  isInvalid: true,
  validationErrors: ["Please fill out this field."],
} as const;

export interface TextFieldState {
  readonly value: string;
  /** What the host `input` calls with an edit: ignored while read-only. */
  readonly onChange: (value: string) => void;
  /** Sets the value without the read-only guard (clearing, reset). */
  readonly setValue: (value: string) => void;
  readonly isInvalid: boolean;
  readonly validationErrors: readonly string[];
  readonly form: FormStateValue | null;
  /** Commits a pending (edited) value's validation when the user leaves or confirms the field. */
  readonly commit: () => void;
  readonly onBlur: (event: StateEvent) => void;
  /** Submits the enclosing form on a plain Enter; true when it handled the key. */
  readonly submitOnEnter: (event: KeyboardEvent) => boolean;
}

/**
 * Value, validation and form registration of one text field. The value is controlled or
 * uncontrolled (`useControlledState`); validation is React Stately's `useFormValidationState`.
 * `"native"` validation (the default) keeps an error back until the edited value is committed
 * (blur, Enter) or the form submits; `"aria"` shows it as the value changes.
 */
export function useTextFieldState(props: TextFieldStateProps): TextFieldState {
  const form = useContext(FormStateContext);
  const behavior = props.validationBehavior ?? form?.validationBehavior ?? "native";
  const defaultValue = props.defaultValue ?? "";
  const [value, setValue] = useControlledState(props.value, defaultValue, props.onChange);
  const validation = useFormValidationState({
    isInvalid: props.isInvalid,
    validate: props.validate,
    validationBehavior: behavior,
    name: props.name,
    value,
    ...(behavior === "native" && props.isRequired === true && value === ""
      ? { builtinValidation: VALUE_MISSING }
      : {}),
  });
  const dirty = useRef(false);
  const commit = useEvent((): void => {
    if (!dirty.current) return;
    dirty.current = false;
    validation.commitValidation();
  });
  const onChange = useEvent((next: string): void => {
    if (props.isReadOnly === true || props.isDisabled === true) return;
    dirty.current = true;
    setValue(next);
  });
  const onBlur = useEvent((): void => commit());
  const submitOnEnter = useEvent((event: KeyboardEvent): boolean => {
    if (event.key !== "Enter" || event.modifiers.length > 0 || event.defaultPrevented) return false;
    if (props.isDisabled === true) return false;
    commit();
    form?.submit();
    return true;
  });
  useFormField(form, {
    name: props.name,
    validationBehavior: behavior,
    value: () => value,
    commit: () => {
      validation.commitValidation();
      return validation.realtimeValidation;
    },
    reset: () => {
      dirty.current = false;
      if (props.value === undefined) setValue(defaultValue);
      validation.resetValidation();
    },
    focus: props.focus,
  });
  return {
    value,
    onChange,
    setValue,
    isInvalid: validation.displayValidation.isInvalid,
    validationErrors: validation.displayValidation.validationErrors,
    form,
    commit,
    onBlur,
    submitOnEnter: (event) => submitOnEnter(event) === true,
  };
}
