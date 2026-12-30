import { watchHandlerProps } from "../../handler-errors.ts";
import { createContext, createElement, useState, type ReactElement, type Ref } from "react";
import { useControlledState } from "react-stately/useControlledState";
import type { DirectHandle } from "../../react/index.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { useValueField } from "../form/use-value-field.ts";
import type { ValidationBehavior } from "../form/form-context.ts";
import { LabelContext } from "../label/label.ts";
import { TextContext } from "../text/text.ts";
import { FieldContext, useField, type FieldResult } from "../shared/field.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { DEFAULT_SLOT, Provider, provide } from "../shared/slots.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import { useMergedRefProp } from "../shared/utils.ts";

export interface TokenFieldRenderProps extends RenderValues {
  /** No token is committed. */
  isEmpty: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
}

export interface TokenFieldProps extends RenderProps<TokenFieldRenderProps> {
  id?: string;
  /** The committed tokens, each once. */
  value?: readonly string[];
  defaultValue?: readonly string[];
  onChange?: (value: string[]) => void;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  /** At least one token is needed. */
  isRequired?: boolean;
  isInvalid?: boolean;
  /** The key of the tokens in the data of a `Form`. */
  name?: string;
  validationBehavior?: ValidationBehavior;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** The text input. */
  ref?: Ref<DirectHandle>;
}

export interface TokenFieldState {
  readonly tokens: readonly string[];
  /** The text not yet committed. */
  readonly draft: string;
  /** What the input calls with an edit: the text before a comma is committed. */
  readonly edit: (text: string) => void;
  /** Turns the draft into a token; false when there is nothing to commit. */
  readonly commit: () => boolean;
  readonly remove: (tokens: ReadonlySet<unknown>) => void;
  readonly isDisabled: boolean;
  readonly isReadOnly: boolean;
  readonly isRequired: boolean;
  readonly isInvalid: boolean;
  readonly field: FieldResult;
}

export const TokenFieldContext = createContext<TokenFieldState | null>(null);

const NO_TOKENS: readonly string[] = [];

/** `tokens` followed by the new ones among `parts`, trimmed; blank and repeated parts are dropped. */
function withTokens(tokens: readonly string[], parts: readonly string[]): readonly string[] {
  const next = new Set(tokens);
  for (const part of parts) if (part.trim() !== "") next.add(part.trim());
  return next.size === tokens.length ? tokens : [...next];
}

/**
 * A text field whose committed values show as removable tokens: put a `TokenInput` in it, with a
 * `Label`, a description `Text` and a `FieldError` as needed. Enter or a comma commits the text,
 * Backspace in the empty input removes the last token.
 */
export function TokenField(given: TokenFieldProps): ReactElement {
  const props = watchHandlerProps(given);
  const isDisabled = props.isDisabled === true;
  const isReadOnly = props.isReadOnly === true;
  const isRequired = props.isRequired === true;
  const [tokens, setTokens] = useControlledState<readonly string[]>(
    props.value,
    props.defaultValue ?? NO_TOKENS,
    (next) => props.onChange?.([...next]),
  );
  // A reset of a controlled field asks for the tokens it started with through `onChange`.
  const [initialTokens] = useState(tokens);
  const [draft, setDraft] = useState("");
  const field = useField({ ...props, ref: undefined });
  const isEditable = !isDisabled && !isReadOnly;
  const inputRef = useMergedRefProp<DirectHandle>(field.fieldProps.ref, props);
  const validity = useValueField({
    name: props.name,
    validationBehavior: props.validationBehavior,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid: props.isInvalid,
    value: tokens.length === 0 ? undefined : tokens,
    // A submit while the text holds the focus takes the draft along as a token.
    flush: () => {
      if (!isEditable || draft.trim() === "") return undefined;
      const next = withTokens(tokens, [draft]);
      state.commit();
      return next;
    },
    reset: () => {
      setDraft("");
      setTokens(props.defaultValue ?? initialTokens);
    },
    focus: field.context.focusControl,
    element: field.context.controlElement,
  });
  const isInvalid = props.isInvalid === true || validity.isInvalid;
  const add = (parts: readonly string[]): void => {
    const next = withTokens(tokens, parts);
    if (next !== tokens) setTokens(next);
  };
  const state: TokenFieldState = {
    tokens,
    draft,
    edit: (text) => {
      if (!isEditable) return;
      const parts = text.split(",");
      const rest = parts.pop() ?? "";
      add(parts);
      setDraft(parts.length === 0 ? rest : rest.trimStart());
    },
    commit: () => {
      if (!isEditable || draft.trim() === "") return false;
      add([draft]);
      setDraft("");
      return true;
    },
    remove: (removed) => {
      if (!isEditable) return;
      const next = tokens.filter((token) => !removed.has(token));
      setTokens(next);
      // The focused token is gone and there is no other to take the focus.
      if (next.length === 0) field.context.focusControl();
    },
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid,
    field: { ...field, fieldProps: { ...field.fieldProps, ref: inputRef } },
  };
  const values: TokenFieldRenderProps = {
    isEmpty: tokens.length === 0,
    isDisabled,
    isInvalid,
    isReadOnly,
    isRequired,
  };
  const resolved = useRenderProps({ ...props, values, defaultClassName: FIELD_STACK });
  return createElement(
    FieldContext.Provider,
    { value: field.context },
    createElement(Provider, {
      values: [
        provide(TokenFieldContext, state),
        provide(LabelContext, { ...field.labelProps, isRequired }),
        provide(TextContext, {
          slots: {
            [DEFAULT_SLOT]: {},
            description: field.descriptionProps,
            errorMessage: field.errorMessageProps,
          },
        }),
        provide(FieldErrorContext, { isInvalid, validationErrors: validity.validationErrors }),
      ],
      children: createElement("div", toIntrinsicProps({ id: props.id, ...resolved })),
    }),
  );
}
