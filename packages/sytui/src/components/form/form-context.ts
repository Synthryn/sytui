import type { DirectHandle } from "../../react/index.ts";
import { createContext, useLayoutEffect, useMemo, useRef } from "react";

/** How a field reports invalidity: `"native"` holds it back until the user commits (blur, Enter, submit) and blocks submit; `"aria"` shows it live and never blocks submit. */
export type ValidationBehavior = "native" | "aria";

/** One field's entry in the data of a submit. */
export type FormValue = string | readonly string[];

/** What a field tells its `Form`; a field registers one while mounted. */
export interface FormField {
  /** The key of the field's value in the submitted data. */
  readonly name: string | undefined;
  /** `"native"` fields block a submit while invalid; `"aria"` fields never do. */
  readonly validationBehavior: ValidationBehavior;
  /** A disabled field is not judged and is left out of the data; a read-only one is only not judged. */
  readonly isDisabled?: boolean;
  readonly isReadOnly?: boolean;
  /** `undefined` leaves the field out of the data; a field with several values returns a list. */
  readonly value: () => FormValue | undefined;
  /** Commits the field's pending validation so the user sees it, then reports whether the field is invalid. */
  readonly commit: () => { isInvalid: boolean; validationErrors: readonly string[] };
  /** Restores the field's default value and clears its validation. */
  readonly reset: () => void;
  /** A submit went through: what the app now sets, such as an emptied field, is not judged. */
  readonly settle?: () => void;
  readonly focus: () => void;
  /** Where the field's control is; an invalid submit focuses the topmost one. */
  readonly element?: () => DirectHandle | null;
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
      get isDisabled() {
        return latest.current.isDisabled === true;
      },
      get isReadOnly() {
        return latest.current.isReadOnly === true;
      },
      value: () => latest.current.value(),
      commit: () => latest.current.commit(),
      reset: () => latest.current.reset(),
      settle: () => latest.current.settle?.(),
      focus: () => latest.current.focus(),
      element: () => latest.current.element?.() ?? null,
    }),
    [],
  );
  useLayoutEffect(() => form?.register(stable), [form, stable]);
}
