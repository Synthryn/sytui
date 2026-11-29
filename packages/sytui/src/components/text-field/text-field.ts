import { omitUndefined } from "../../runtime/optional.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { LabelContext } from "../label/label.ts";
import { TextContext } from "../text/text.ts";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
import { FieldContext, useField } from "../shared/field.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import {
  DEFAULT_SLOT,
  Provider,
  createSlotContext,
  provide,
  useContextProps,
} from "../shared/slots.ts";
import { TextAreaContext } from "../text-area/text-area.ts";
import { continuingKeys, InputContext, type InputProps } from "./input.ts";
import { useTextFieldState, type TextFieldState } from "./text-field-state.ts";
import type { ValidationBehavior } from "../form/form-context.ts";
import type { ValidationResult } from "../form/form-validation.ts";

export interface TextFieldRenderProps extends RenderValues {
  isEmpty: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
}

/** The props `TextField`, `TextArea` fields and `SearchField` share. */
export interface TextFieldBaseProps {
  id?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  /** Returns the error message(s) of an invalid value; nothing or `true` when valid. */
  validate?: (value: string) => ValidationResult;
  validationBehavior?: ValidationBehavior;
  /** The key of the value in `Form`'s submitted data. */
  name?: string;
  autoFocus?: boolean;
  excludeFromTabOrder?: boolean;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Set by an `Autocomplete`: the item of its collection that has virtual focus, and that it filters as the text changes. */
  "aria-activedescendant"?: string;
  "aria-autocomplete"?: "list" | "none";
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export interface TextFieldProps extends TextFieldBaseProps, RenderProps<TextFieldRenderProps> {}

export const TextFieldContext = createSlotContext<TextFieldProps, DirectHandle>();

const TEXT_FIELD_CLASS_NAME = FIELD_STACK;

/** What a field passes its input(s): value, naming, focus and validation state. */
export function fieldInputProps(
  props: TextFieldBaseProps,
  state: TextFieldState,
  field: ReturnType<typeof useField>,
): InputProps {
  const { ref, ...naming } = field.fieldProps;
  return omitUndefined({
    ...naming,
    ...(props["aria-activedescendant"] === undefined
      ? {}
      : { "aria-activedescendant": props["aria-activedescendant"] }),
    ...(props["aria-autocomplete"] === undefined
      ? {}
      : { "aria-autocomplete": props["aria-autocomplete"] }),
    ref,
    value: state.value,
    onChange: state.onChange,
    isDisabled: props.isDisabled === true,
    isReadOnly: props.isReadOnly === true,
    isRequired: props.isRequired === true,
    isInvalid: state.isInvalid,
    ...(props.autoFocus === undefined ? {} : { autoFocus: props.autoFocus }),
    ...(props.excludeFromTabOrder === undefined
      ? {}
      : { excludeFromTabOrder: props.excludeFromTabOrder }),
    ...(props.onFocus === undefined ? {} : { onFocus: props.onFocus }),
    onBlur: (event: StateEvent) => {
      state.onBlur(event);
      props.onBlur?.(event);
    },
    ...(props.onFocusChange === undefined ? {} : { onFocusChange: props.onFocusChange }),
    ...(props.onKeyUp === undefined ? {} : { onKeyUp: props.onKeyUp }),
    ...(props.onKeyDown === undefined ? {} : { onKeyDown: continuingKeys(props).onKeyDown }),
  });
}

/** The root element and contexts every field shares; `children` is what `renderProps` resolved. */
export function useFieldRoot(options: {
  props: TextFieldBaseProps & RenderProps<TextFieldRenderProps>;
  ref: Ref<DirectHandle> | undefined;
  state: TextFieldState;
  field: ReturnType<typeof useField>;
  /** The field's own contexts: `InputContext`, `TextAreaContext`, `ButtonContext`. */
  contexts: readonly ReturnType<typeof provide>[];
  defaultClassName: string;
}): ReactElement {
  const { props, state, field } = options;
  const values: TextFieldRenderProps = {
    isEmpty: state.value === "",
    isDisabled: props.isDisabled === true,
    isInvalid: state.isInvalid,
    isReadOnly: props.isReadOnly === true,
    isRequired: props.isRequired === true,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: options.defaultClassName,
  });
  const root = createElement(
    "div",
    toIntrinsicProps({ id: props.id, ...resolved, ref: options.ref }),
  );
  return createElement(
    FieldContext.Provider,
    { value: field.context },
    createElement(Provider, {
      values: [
        provide(LabelContext, { ...field.labelProps, isRequired: props.isRequired === true }),
        provide(TextContext, {
          slots: {
            [DEFAULT_SLOT]: {},
            description: field.descriptionProps,
            errorMessage: field.errorMessageProps,
          },
        }),
        provide(FieldErrorContext, {
          isInvalid: state.isInvalid,
          validationErrors: state.validationErrors,
        }),
        ...options.contexts,
      ],
      children: root,
    }),
  );
}

/**
 * A labelled text entry: compose `Label`, `Input`, `Text slot="description"` and `FieldError`
 * inside it. Enter submits the enclosing `Form`.
 */
export function TextField(props: TextFieldProps): ReactElement {
  const [merged, ref] = useContextProps(props, TextFieldContext);
  const field = useField({ ...merged, ref: undefined });
  const state = useTextFieldState({ ...merged, focus: field.context.focusControl });
  const input = fieldInputProps(merged, state, field);
  const onKeyDown = input.onKeyDown;
  return useFieldRoot({
    props: merged,
    ref,
    state,
    field,
    defaultClassName: TEXT_FIELD_CLASS_NAME,
    contexts: [
      provide(TextAreaContext, input),
      provide(InputContext, {
        ...input,
        onKeyDown: (event: KeyboardEvent) => {
          onKeyDown?.(event);
          state.submitOnEnter(event);
        },
      }),
    ],
  });
}
