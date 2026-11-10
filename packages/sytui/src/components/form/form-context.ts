import { createContext, useLayoutEffect, useMemo, useRef } from "react";

/** How a field reports invalidity: `"native"` holds it back until the user commits (blur, Enter, submit) and blocks submit; `"aria"` shows it live and never blocks submit. */
export type ValidationBehavior = "native" | "aria";

/** What a field tells its `Form`; a field registers one while mounted. */
export interface FormField {
  /** The key of the field's value in the submitted data. */
  readonly name: string | undefined;
  /** `"native"` fields block a submit while invalid; `"aria"` fields never do. */
  readonly validationBehavior: ValidationBehavior;
  readonly value: () => string;
  /** Commits the field's pending validation so the user sees it, then reports whether the field is invalid. */
  readonly commit: () => { isInvalid: boolean; validationErrors: readonly string[] };
  /** Restores the field's default value and clears its validation. */
  readonly reset: () => void;
  readonly focus: () => void;
}

/** What fields read from their `Form` (`useContext(FormStateContext)`); also how a control outside a field triggers submit/reset. */
export interface FormStateValue {
  readonly validationBehavior: ValidationBehavior;
  register(field: FormField): () => void;
  /** Validates every field, then (when valid, or in `"aria"` behaviour) calls `onSubmit` with the named values. */
  submit(): void;
  /** Resets every field, then calls `onReset`. */
  reset(): void;
}

export const FormStateContext = createContext<FormStateValue | null>(null);

/** Registers `field` with the enclosing form for the component's life; the form always calls the latest `field`. */
export function useFormField(form: FormStateValue | null, field: FormField): void {
  const latest = useRef(field);
  useLayoutEffect(() => {
    latest.current = field;
  });
  const stable = useMemo<FormField>(
    () => ({
      get name() {
        return latest.current.name;
      },
      get validationBehavior() {
        return latest.current.validationBehavior;
      },
      value: () => latest.current.value(),
      commit: () => latest.current.commit(),
      reset: () => latest.current.reset(),
      focus: () => latest.current.focus(),
    }),
    [],
  );
  useLayoutEffect(() => form?.register(stable), [form, stable]);
}
