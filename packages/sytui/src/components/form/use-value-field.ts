import type { DirectHandle } from "../../react/index.ts";
import { useContext, useEffect, useRef, useState } from "react";
import { useValidationBehavior } from "../date-field/date-field-frame.ts";
import { requiredString } from "../date-field/required-validation.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  useFormValidationState,
  type FormValidation,
  type ValidationResult,
} from "./form-validation.ts";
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

const VALID: FormValidation = { isInvalid: false, validationErrors: [] };

export interface ValueFieldInput extends ValueFieldProps {
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  isInvalid?: boolean | undefined;
  /** What the form submits; `undefined` leaves the key out, as an unchecked box does. */
  value: FormValue | undefined;
  /** A verdict of the control's own state, judged when the value is not missing. */
  verdict?: FormValidation | undefined;
  /** The control's own `validate`, where its state does not run it; judged like any other. */
  validate?: (() => ValidationResult) | undefined;
  onCommit?: () => void;
  /** Takes what the user entered but has not confirmed into the value, at a submit; returns that value. */
  flush?: () => FormValue | undefined;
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
    validate: input.validate,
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
  // The change that comes with a reset or a submit that went through is not the user's: take it as is.
  const [settled, setSettled] = useState(0);
  const adopted = useRef(settled);
  const settle = (): void => {
    validation.resetValidation();
    setSettled((count) => count + 1);
  };
  useEffect(() => {
    if (adopted.current !== settled) {
      adopted.current = settled;
      last.current = shownValue;
      return;
    }
    if (last.current === shownValue) return;
    last.current = shownValue;
    validation.commitValidation();
  });
  // The value a submit flushed, until the control renders it.
  const flushed = useRef<FormValue | undefined>(undefined);
  useEffect(() => {
    flushed.current = undefined;
  });
  useFormField(form, {
    name: input.name,
    isDisabled: input.isDisabled,
    isReadOnly: input.isReadOnly,
    validationBehavior: behavior,
    value: () => flushed.current ?? input.value,
    commit: () => {
      if (!validation.displayValidation.isInvalid) validation.commitValidation();
      input.onCommit?.();
      flushed.current = input.flush?.();
      // A flushed value fills the field, so it is not missing.
      const own =
        flushed.current !== undefined && missing && input.isInvalid === undefined
          ? VALID
          : validation.realtimeValidation;
      return own.isInvalid ? own : (input.verdict ?? own);
    },
    reset: () => {
      input.reset();
      settle();
    },
    settle,
    focus: input.focus,
    element: input.element,
  });
  return validation.displayValidation;
}
