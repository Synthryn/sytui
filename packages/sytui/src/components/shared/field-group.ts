import { useMemo, useRef, useState, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { focusFirst } from "../../direct-focus.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { FieldContext, useField } from "./field.ts";
import { DEFAULT_SLOT, provide, type ProvidedValue } from "./slots.ts";
import { mergeRefs, useEvent } from "./utils.ts";
import { LabelContext } from "../label/label.ts";
import { TextContext } from "../text/text.ts";

export interface UseFieldGroupInput {
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "aria-describedby"?: string | undefined;
  isDisabled: boolean;
  isInvalid: boolean;
  /** The group's label ends in the required marker. */
  isRequired?: boolean | undefined;
  ref: Ref<DirectHandle> | undefined;
}

export interface FieldGroup {
  /** Host props of the group's root element: its ref, naming and focus-within handlers. */
  hostProps: Record<string, unknown>;
  /** Slot contexts of the group's `Label`, description `Text` and `FieldError`; nest them around the root. */
  provided: readonly ProvidedValue[];
  /** A descendant holds focus. */
  isFocusWithin: boolean;
  /** The group's own handle, once mounted. */
  root: { readonly current: DirectHandle | null };
}

/**
 * What CheckboxGroup and RadioGroup share: a labelled field (the `Label`, description and
 * `FieldError` of the group name and describe it), a `Label` press that focuses the first
 * control, and focus-within tracking.
 */
export function useFieldGroup(input: UseFieldGroupInput): FieldGroup {
  const root = useRef<DirectHandle | null>(null);
  const ref = useMemo(() => mergeRefs<DirectHandle>(root, input.ref), [input.ref]);
  const field = useField({
    ref,
    ...(input["aria-label"] === undefined ? {} : { "aria-label": input["aria-label"] }),
    ...(input["aria-labelledby"] === undefined
      ? {}
      : { "aria-labelledby": input["aria-labelledby"] }),
    ...(input["aria-describedby"] === undefined
      ? {}
      : { "aria-describedby": input["aria-describedby"] }),
  });
  const [within, setWithin] = useState(false);
  const onFocusWithin = useEvent(() => setWithin(true));
  const onBlurWithin = useEvent(() => setWithin(false));
  const focusControl = useEvent(() => {
    if (root.current !== null) focusFirst(root.current);
  });
  return {
    hostProps: {
      ...field.fieldProps,
      onFocusWithin,
      onBlurWithin,
    },
    provided: [
      provide(FieldContext, field.context),
      provide(LabelContext, {
        id: field.labelProps.id,
        isRequired: input.isRequired === true,
        onPointerDown: focusControl,
      }),
      provide(TextContext, {
        slots: {
          // A bare `<Text>` in the group is allowed and unnamed.
          [DEFAULT_SLOT]: {},
          description: field.descriptionProps,
          errorMessage: field.errorMessageProps,
        },
      }),
      provide(FieldErrorContext, { isInvalid: input.isInvalid, validationErrors: [] }),
    ],
    isFocusWithin: within && !input.isDisabled,
    root,
  };
}
