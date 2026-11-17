import { FORM_STACK } from "../shared/spacing.ts";
import { createElement, useMemo, useRef, type ReactElement, type Ref } from "react";
import { FormValidationContext } from "react-stately/private/form/useFormValidationState";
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
  type FormStateValue,
  type ValidationBehavior,
} from "./form-context.ts";

export type FormRenderProps = RenderValues;

/** What `onSubmit` receives: the value of every field that has a `name` (the `FormData` of the web). */
export interface FormSubmitEvent {
  readonly type: "submit";
  readonly data: Readonly<Record<string, string>>;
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

export const FORM_CLASS_NAME = FORM_STACK;

/**
 * Groups fields. Enter in a `TextField` or `SearchField` submits it; `FormStateContext` lets any
 * control submit or reset it. With `validationBehavior="native"` (the default) an invalid field
 * blocks the submit, calls `onInvalid` and takes focus.
 */
export function Form(props: FormProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, FormContext);
  const { validationBehavior = "native", validationErrors } = merged;
  const fields = useRef(new Set<FormField>());
  const submit = useEvent((): void => {
    const all = [...fields.current];
    const results = all.map((field) => ({ field, ...field.commit() }));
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
      invalid[0]?.field.focus();
      return;
    }
    const data: Record<string, string> = {};
    for (const field of all) if (field.name !== undefined) data[field.name] = field.value();
    merged.onSubmit?.({ type: "submit", data });
  });
  const reset = useEvent((): void => {
    for (const field of fields.current) field.reset();
    merged.onReset?.({ type: "reset" });
  });
  const state = useMemo<FormStateValue>(
    () => ({
      validationBehavior,
      register: (field) => {
        fields.current.add(field);
        return () => {
          fields.current.delete(field);
        };
      },
      submit: () => submit(),
      reset: () => reset(),
    }),
    [validationBehavior, submit, reset],
  );
  const resolved = useRenderProps({ ...merged, values: {}, defaultClassName: FORM_CLASS_NAME });
  return createElement(
    FormStateContext.Provider,
    { value: state },
    createElement(
      FormValidationContext.Provider,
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
