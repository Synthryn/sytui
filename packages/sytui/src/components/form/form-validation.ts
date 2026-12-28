import { useContext, useMemo, useState, useRef } from "react";
import { formValidationContext } from "../shared/lazy-stately.ts";
import type { ValidationBehavior } from "./form-context.ts";

/** What `validate` may return: a message, messages, or nothing/`true` for valid. */
export type ValidationResult = string | string[] | true | null | undefined;

export interface FormValidation {
  readonly isInvalid: boolean;
  readonly validationErrors: readonly string[];
}

export interface FormValidationState {
  /** The validity right now, whatever is displayed; what a form submit judges. */
  readonly realtimeValidation: FormValidation;
  /** The validity the user sees: `"native"` holds an edit's result back until `commitValidation`. */
  readonly displayValidation: FormValidation;
  /** Shows the realtime validity (after the next render, so it judges the latest value) and drops server errors. */
  commitValidation(): void;
  /** Shows a valid field again (form reset). */
  resetValidation(): void;
}

export interface UseFormValidationStateProps {
  /** A controlled invalid flag; wins over every other source. */
  isInvalid?: boolean | undefined;
  validate?: ((value: string) => ValidationResult) | undefined;
  validationBehavior: ValidationBehavior;
  /** The key of the field's server errors in `Form`'s `validationErrors`. */
  name?: string | undefined;
  value: string;
  /** A constraint the field itself checks (a required empty value). */
  builtinValidation?: FormValidation | undefined;
}

const VALID: FormValidation = { isInvalid: false, validationErrors: [] };

const asArray = (error: string | string[] | undefined): string[] =>
  error === undefined || error === "" ? [] : typeof error === "string" ? [error] : error;

const invalidWith = (errors: readonly string[]): FormValidation | null =>
  errors.length > 0 ? { isInvalid: true, validationErrors: errors } : null;

const sameValidation = (a: FormValidation, b: FormValidation): boolean =>
  a === b ||
  (a.isInvalid === b.isInvalid &&
    a.validationErrors.length === b.validationErrors.length &&
    a.validationErrors.every((error, index) => error === b.validationErrors[index]));

/**
 * The validation of one field, shaped after React Stately's `useFormValidationState` (whose
 * package, `@react-stately/form`, is not a dependency; `react-stately` exports only its context,
 * which carries the server errors used here). Sources by priority: `isInvalid`, server errors,
 * `validate`, `builtinValidation`.
 */
export function useFormValidationState(props: UseFormValidationStateProps): FormValidationState {
  const { isInvalid, validate, validationBehavior, name, value, builtinValidation } = props;
  const controlled: FormValidation | null =
    isInvalid === undefined ? null : { isInvalid, validationErrors: [] };
  const client = useMemo(() => {
    const result = validate?.(value);
    return result === undefined || result === null || result === true
      ? null
      : invalidWith(asArray(result));
  }, [validate, value]);
  const serverErrors = useContext(formValidationContext());
  const serverMessages = useMemo(
    () => (name === undefined ? [] : asArray(serverErrors[name])),
    [serverErrors, name],
  );
  // Server errors show when the form hands over new ones, and clear when the field commits.
  const [lastServerErrors, setLastServerErrors] = useState(serverErrors);
  const [serverCleared, setServerCleared] = useState(false);
  if (serverErrors !== lastServerErrors) {
    setLastServerErrors(serverErrors);
    setServerCleared(false);
  }
  const server = invalidWith(serverCleared ? [] : serverMessages);
  // The errors a commit cleared, so a submit in the same turn no longer judges them.
  const clearedErrors = useRef<typeof serverErrors | null>(null);
  const [shown, setShown] = useState<FormValidation>(VALID);
  const [commitQueued, setCommitQueued] = useState(false);
  // A queued commit shows what this render validates, so a value changed in the same event counts.
  if (commitQueued) {
    setCommitQueued(false);
    const next = client ?? builtinValidation ?? VALID;
    if (!sameValidation(next, shown)) setShown(next);
  }
  const display =
    validationBehavior === "native"
      ? (controlled ?? server ?? shown)
      : (controlled ?? server ?? client ?? builtinValidation ?? shown);
  return {
    get realtimeValidation() {
      const judged = clearedErrors.current === serverErrors ? null : server;
      return controlled ?? judged ?? client ?? builtinValidation ?? VALID;
    },
    displayValidation: display,
    commitValidation: () => {
      if (validationBehavior === "native") setCommitQueued(true);
      clearedErrors.current = serverErrors;
      setServerCleared(true);
    },
    resetValidation: () => {
      setShown(VALID);
      setCommitQueued(false);
      setServerCleared(true);
    },
  };
}
