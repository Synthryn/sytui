import { useEffect, useRef } from "react";
import type { DateFieldState } from "react-stately/useDateFieldState";
import { useFormValidationState, type FormValidation } from "../form/form-validation.ts";
import type { ValidationBehavior } from "../form/form-context.ts";
import { useLocale } from "../shared/i18n.ts";
import { defineStrings } from "../shared/strings.ts";

export const requiredString = defineStrings("validation", {
  en: { valueMissing: "Please fill out this field." },
  de: { valueMissing: "Bitte füllen Sie dieses Feld aus." },
  ja: { valueMissing: "このフィールドを入力してください。" },
  he: { valueMissing: "נא למלא שדה זה." },
});

type Verdict = DateFieldState["displayValidation"];

/** The slice of a React Stately date, time or picker state that judges its value. */
interface ValidatedState {
  readonly displayValidation: Verdict;
  readonly realtimeValidation: Verdict;
  commitValidation(): void;
  resetValidation(): void;
}

export interface RequiredInput {
  isRequired: boolean | undefined;
  validationBehavior: ValidationBehavior;
  /** Nothing is chosen (a partial date counts as nothing). */
  isEmpty: boolean;
}

/** The verdict of the state, else a required empty value (`valueMissing`). */
function merge(own: Verdict, required: FormValidation): Verdict {
  if (own.isInvalid || !required.isInvalid) return own;
  return {
    ...own,
    isInvalid: true,
    validationErrors: [...required.validationErrors],
    // The state is valid here, so only `valueMissing` is set.
    validationDetails: {
      badInput: false,
      customError: false,
      patternMismatch: false,
      rangeOverflow: false,
      rangeUnderflow: false,
      stepMismatch: false,
      tooLong: false,
      tooShort: false,
      typeMismatch: false,
      valueMissing: true,
      valid: false,
    },
  };
}

/**
 * Adds `isRequired` to a React Stately date, time or picker state, which does not judge it (the
 * browser's hidden input does in React Aria). Like `Select`, `"native"` validation only: an empty
 * required value is invalid, shown once the user leaves the field or the form submits, and blocks
 * the submit; `"aria"` publishes `aria-required` and nothing more.
 */
export function useRequired<S extends ValidatedState>(state: S, input: RequiredInput): S {
  const { locale } = useLocale();
  const { isRequired, validationBehavior, isEmpty } = input;
  const missing = validationBehavior === "native" && isRequired === true && isEmpty;
  const required = useFormValidationState({
    validationBehavior,
    value: isEmpty ? "" : "set",
    ...(missing
      ? {
          builtinValidation: {
            isInvalid: true,
            validationErrors: [requiredString(locale, "valueMissing")],
          },
        }
      : {}),
  });
  const displayValidation = merge(state.displayValidation, required.displayValidation);
  return {
    ...state,
    isInvalid: displayValidation.isInvalid,
    displayValidation,
    get realtimeValidation() {
      return merge(state.realtimeValidation, required.realtimeValidation);
    },
    commitValidation: () => {
      state.commitValidation();
      required.commitValidation();
    },
    resetValidation: () => {
      state.resetValidation();
      required.resetValidation();
    },
  };
}

/**
 * An edit under a shown error commits at once, as a choice does in the other fields: the next
 * submit then judges the new value, not a server's verdict on the old one.
 */
export function useRecommitOnEdit(
  state: { readonly displayValidation: { readonly isInvalid: boolean }; commitValidation(): void },
  value: string,
): void {
  const last = useRef(value);
  useEffect(() => {
    if (last.current === value) return;
    last.current = value;
    if (state.displayValidation.isInvalid) state.commitValidation();
  });
}
