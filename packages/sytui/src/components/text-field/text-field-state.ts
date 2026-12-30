import type { DirectHandle } from "../../react/index.ts";
import { useContext, useRef, useState } from "react";
import { useControlledState } from "react-stately/useControlledState";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
import { useEvent } from "../shared/utils.ts";
import { useLocale } from "../shared/i18n.ts";
import { requiredString } from "../date-field/required-validation.ts";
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
  element: () => DirectHandle | null;
}

export interface TextFieldState {
  readonly value: string;
  /** What the host `input` calls with an edit: ignored while read-only. */
  readonly onChange: (value: string) => void;
  /** Sets the value without the read-only guard (clearing, reset). */
  readonly setValue: (value: string) => void;
  readonly isInvalid: boolean;
  readonly validationErrors: readonly string[];
  readonly form: FormStateValue | null;
  readonly commit: () => void;
  readonly onBlur: (event: StateEvent) => void;
  /** Submits the enclosing form on a plain Enter; true when it handled the key. */
  readonly submitOnEnter: (event: KeyboardEvent) => boolean;
}

/**
 * `"native"` validation (the default) holds an error back until the edited value is committed
 * (blur, Enter) or submitted; `"aria"` shows it as the value changes.
 */
export function useTextFieldState(props: TextFieldStateProps): TextFieldState {
  const form = useContext(FormStateContext);
  const behavior = props.validationBehavior ?? form?.validationBehavior ?? "native";
  const defaultValue = props.defaultValue ?? "";
  const [value, setValue] = useControlledState(props.value, defaultValue, props.onChange);
  // A reset of a controlled field asks for the value it started with through `onChange`.
  const [initialValue] = useState(value);
  const { locale } = useLocale();
  const validation = useFormValidationState({
    isInvalid: props.isInvalid,
    validate: props.validate,
    validationBehavior: behavior,
    name: props.name,
    value,
    ...(behavior === "native" && props.isRequired === true && value === ""
      ? {
          builtinValidation: {
            isInvalid: true,
            validationErrors: [requiredString(locale, "valueMissing")],
          },
        }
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
  const submitOnEnter = useEvent((event: KeyboardEvent): boolean => {
    if (event.key !== "Enter" || event.modifiers.length > 0 || event.defaultPrevented) return false;
    if (props.isDisabled === true) return false;
    commit();
    form?.submit();
    return true;
  });
  useFormField(form, {
    name: props.name,
    isDisabled: props.isDisabled === true,
    isReadOnly: props.isReadOnly === true,
    validationBehavior: behavior,
    value: () => value,
    commit: () => {
      commit();
      // An error already shown stays: a submit did not fix it (a server error clears on an edit).
      if (!validation.displayValidation.isInvalid) validation.commitValidation();
      return validation.realtimeValidation;
    },
    reset: () => {
      dirty.current = false;
      setValue(props.defaultValue ?? initialValue);
      validation.resetValidation();
    },
    settle: () => {
      dirty.current = false;
      validation.resetValidation();
    },
    focus: props.focus,
    element: props.element,
  });
  return {
    value,
    onChange,
    setValue,
    isInvalid: validation.displayValidation.isInvalid,
    validationErrors: validation.displayValidation.validationErrors,
    form,
    commit,
    onBlur: commit,
    submitOnEnter,
  };
}
