import { FORM_STACK } from "../shared/spacing.ts";
import { createElement, useMemo, useState, type ReactElement, type Ref } from "react";
import { formValidationContext } from "../shared/lazy-stately.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useEvent } from "../shared/utils.ts";
import {
  FormStateContext,
  type FormField,
  type FormValue,
  type FormStateValue,
  type ValidationBehavior,
} from "./form-context.ts";

export type FormRenderProps = RenderValues;

/** What `onSubmit` receives: the value of every registered field that has a `name` (see `Form`). */
export type { FormValue };

export interface FormSubmitEvent {
  readonly type: "submit";
  /** A `CheckboxGroup` holds the list of its selected values. */
  readonly data: Readonly<Record<string, FormValue>>;
}

export interface FormResetEvent {
  readonly type: "reset";
}

/** What `onInvalid` receives when a `"native"` form blocks a submit: every invalid field. */
export interface FormInvalidEvent {
  readonly type: "invalid";
  readonly fields: readonly {
    readonly name: string | undefined;
    readonly validationErrors: readonly string[];
  }[];
}

export interface FormProps extends RenderProps<FormRenderProps> {
  id?: string;
  /** Default for the fields inside; a field's own `validationBehavior` wins. */
  validationBehavior?: ValidationBehavior;
  /** Server-side errors by field `name`; a field shows its own until its value changes. */
  validationErrors?: Readonly<Record<string, string | string[]>>;
  onSubmit?: (event: FormSubmitEvent) => void;
  onReset?: (event: FormResetEvent) => void;
  onInvalid?: (event: FormInvalidEvent) => void;
  /** A form publishes to accessibility only with a name. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const FormContext = createSlotContext<FormProps, DirectHandle>();

const FORM_CLASS_NAME = FORM_STACK;

/**
 * The field highest on screen, leftmost in a row. Fields register as they mount, which is not the
 * order they show in once one mounts later; one without a placement comes after the placed ones.
 */
function topmost(fields: readonly FormField[]): FormField | undefined {
  let first = fields[0];
  let at = first?.element?.()?.getRect() ?? null;
  for (const field of fields.slice(1)) {
    const rect = field.element?.()?.getRect() ?? null;
    if (rect === null) continue;
    if (at === null || rect.row < at.row || (rect.row === at.row && rect.column < at.column)) {
      first = field;
      at = rect;
    }
  }
  return first;
}

/**
 * Groups fields. Enter in a `TextField` or `SearchField` submits it; `FormStateContext` lets any
 * control submit or reset it. `TextField`, `TextArea`, `SearchField`, `NumberField`, `ColorField`, `Checkbox`,
 * `CheckboxGroup`, `RadioGroup`, `Switch`, `TokenField`, `ComboBox`, `Select` and the date and
 * time fields and pickers register with it. With `validationBehavior="native"` (the default) an invalid registered
 * field blocks the submit, calls `onInvalid` and takes focus.
 */
export function Form(props: FormProps): ReactElement {
  const [merged, ref] = useContextProps(props, FormContext);
  const { validationBehavior = "native", validationErrors } = merged;
  const [fields] = useState(() => new Set<FormField>());
  const submit = useEvent((): void => {
    const all = [...fields].filter((field) => field.isDisabled !== true);
    const judged = all.filter((field) => field.isReadOnly !== true);
    const results = judged.map((field) => ({ field, ...field.commit() }));
    const invalid = results.filter(
      (result) => result.isInvalid && result.field.validationBehavior === "native",
    );
    if (invalid.length > 0) {
      merged.onInvalid?.({
        type: "invalid",
        fields: invalid.map(({ field, validationErrors: errors }) => ({
          name: field.name,
          validationErrors: errors,
        })),
      });
      topmost(invalid.map((result) => result.field))?.focus();
      return;
    }
    const data: Record<string, FormValue> = {};
    for (const field of all) {
      const value = field.value();
      if (field.name !== undefined && value !== undefined) data[field.name] = value;
    }
    // Before the handler: an error it brings back must still show.
    for (const field of judged) field.settle?.();
    merged.onSubmit?.({ type: "submit", data });
  });
  const reset = useEvent((): void => {
    for (const field of fields) field.reset();
    merged.onReset?.({ type: "reset" });
  });
  const state = useMemo<FormStateValue>(
    () => ({
      validationBehavior,
      register: (field) => {
        fields.add(field);
        return () => {
          fields.delete(field);
        };
      },
      submit: () => submit(),
      reset: () => reset(),
    }),
    [validationBehavior, fields, submit, reset],
  );
  const resolved = useRenderProps({ ...merged, values: {}, defaultClassName: FORM_CLASS_NAME });
  return createElement(
    FormStateContext.Provider,
    { value: state },
    createElement(
      formValidationContext().Provider,
      { value: validationErrors ?? NO_ERRORS },
      createElement(
        "div",
        toIntrinsicProps({
          id: merged.id,
          "aria-label": merged["aria-label"],
          "aria-labelledby": merged["aria-labelledby"],
          ...resolved,
          role: "form",
          ref,
        }),
      ),
    ),
  );
}

const NO_ERRORS: Readonly<Record<string, string | string[]>> = Object.freeze({});
