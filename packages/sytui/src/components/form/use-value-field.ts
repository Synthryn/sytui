import type { DirectHandle } from "../../react/index.ts";
import { useContext, useEffect, useRef } from "react";
import { useValidationBehavior } from "../date-field/date-field-frame.ts";
import { requiredString } from "../date-field/required-validation.ts";
import { useLocale } from "../shared/i18n.ts";
import { useFormValidationState, type FormValidation } from "./form-validation.ts";
import {
  FormStateContext,
  useFormField,
  type FormValue,
  type ValidationBehavior,
} from "./form-context.ts";

interface ValueFieldProps {
  /** The key of the value in the data of the enclosing `Form`. */
  name?: string | undefined;
  validationBehavior?: ValidationBehavior | undefined;
}

export interface ValueFieldInput extends ValueFieldProps {
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  isInvalid?: boolean | undefined;
  /** What the form submits; `undefined` leaves the key out, as an unchecked box does. */
  value: FormValue | undefined;
  /** A verdict of the control's own state, judged when the value is not missing. */
  verdict?: FormValidation | undefined;
  onCommit?: () => void;
  reset: () => void;
  focus: () => void;
  element: () => DirectHandle | null;
}

/** Takes a control that is no text field into the enclosing `Form`, like a named native control. */
export function useValueField(input: ValueFieldInput): FormValidation {
  const form = useContext(FormStateContext);
  const behavior = useValidationBehavior(input.validationBehavior);
  const { locale } = useLocale();
  const missing = input.isRequired && !input.isDisabled && (input.value?.length ?? 0) === 0;
  const validation = useFormValidationState({
    isInvalid: input.isInvalid,
    validationBehavior: behavior,
    name: input.name,
    value: String(input.value ?? ""),
    ...(missing && behavior === "native"
      ? {
          builtinValidation: {
            isInvalid: true,
            validationErrors: [requiredString(locale, "valueMissing")],
          },
        }
      : {}),
  });
  // A change commits, so an error shown by a submit goes away when the value is fixed.
  const shownValue = String(input.value);
  const last = useRef(shownValue);
  useEffect(() => {
    if (last.current === shownValue) return;
    last.current = shownValue;
    validation.commitValidation();
  });
  useFormField(form, {
    name: input.name,
    isDisabled: input.isDisabled,
    isReadOnly: input.isReadOnly,
    validationBehavior: behavior,
    value: () => input.value,
    commit: () => {
      if (!validation.displayValidation.isInvalid) validation.commitValidation();
      input.onCommit?.();
      const own = validation.realtimeValidation;
      return own.isInvalid ? own : (input.verdict ?? own);
    },
    reset: () => {
      input.reset();
      validation.resetValidation();
    },
    focus: input.focus,
    element: input.element,
  });
  return validation.displayValidation;
}
