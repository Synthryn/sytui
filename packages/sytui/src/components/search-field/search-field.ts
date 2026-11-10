import { createContext, createElement, useContext, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "@sytui/react";
import type { KeyboardEvent, PressEvent } from "../shared/events.ts";
import { useField } from "../shared/field.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePress } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { InputContext } from "../text-field/input.ts";
import {
  fieldInputProps,
  renderField,
  type TextFieldBaseProps,
  type TextFieldRenderProps,
} from "../text-field/text-field.ts";
import { useTextFieldState } from "../text-field/text-field-state.ts";

export type SearchFieldRenderProps = TextFieldRenderProps;

/**
 * `value`, `defaultValue`, `onChange`, `name`, `isDisabled`, `isReadOnly`, `isRequired`,
 * `isInvalid`, `validate`, `validationBehavior`, `autoFocus` and `slot` as for `TextField`, plus:
 */
export interface SearchFieldProps extends TextFieldBaseProps, RenderProps<SearchFieldRenderProps> {
  /** Called with the value when Enter is pressed. */
  onSubmit?: (value: string) => void;
  /** Called when the clear button or Escape cleared a non-empty value. */
  onClear?: () => void;
}

export const SearchFieldContext = createSlotContext<SearchFieldProps, DirectHandle>();

export const SEARCH_FIELD_CLASS_NAME = "flex-col";

/** What `SearchFieldClearButton` reads from its field. */
export interface SearchFieldClearValue {
  readonly isEmpty: boolean;
  readonly isDisabled: boolean;
  /** Clears a non-empty value, calls `onClear` and puts focus back in the input. */
  readonly clear: () => void;
}

export const SearchFieldClearContext = createContext<SearchFieldClearValue | null>(null);

/**
 * A text field for queries: Escape clears a non-empty value (an empty one lets Escape travel on),
 * Enter calls `onSubmit` (and submits the enclosing `Form`), and `SearchFieldClearButton` clears.
 */
export function SearchField(props: SearchFieldProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, SearchFieldContext);
  const field = useField({ ...merged, ref: undefined });
  const state = useTextFieldState({ ...merged, focus: field.context.focusControl });
  const input = fieldInputProps(merged, state, field);
  const editable = merged.isDisabled !== true && merged.isReadOnly !== true;
  const clear = (): void => {
    if (!editable || state.value === "") return;
    state.setValue("");
    merged.onClear?.();
    field.context.focusControl();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    input.onKeyDown?.(event);
    if (event.key === "Escape" && event.modifiers.length === 0) {
      if (state.value === "" || !editable) event.continuePropagation();
      else clear();
    } else if (event.key === "Enter" && event.modifiers.length === 0 && !event.defaultPrevented) {
      if (merged.isDisabled !== true) merged.onSubmit?.(state.value);
      state.submitOnEnter(event);
    }
  };
  const rendered = renderField({
    props: merged,
    ref,
    state,
    field,
    defaultClassName: SEARCH_FIELD_CLASS_NAME,
    inputs: [provide(InputContext, { ...input, role: "searchbox", onKeyDown })],
  });
  return createElement(
    SearchFieldClearContext.Provider,
    {
      value: { isEmpty: state.value === "", isDisabled: !editable, clear },
    },
    rendered,
  );
}

export interface SearchFieldClearButtonRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
}

export interface SearchFieldClearButtonProps extends RenderProps<SearchFieldClearButtonRenderProps> {
  id?: string;
  "aria-label"?: string;
  onPress?: (event: PressEvent) => void;
  ref?: Ref<DirectHandle>;
}

export const SEARCH_FIELD_CLEAR_BUTTON_CLASS_NAME =
  "text-muted-foreground px-1 data-[hovered]:text-foreground data-[pressed]:text-primary data-[focus-visible]:text-foreground";

/** Clears the `SearchField` it sits in. It renders nothing while the field is empty, and Tab skips it (Escape clears from the keyboard). */
export function SearchFieldClearButton(props: SearchFieldClearButtonProps): ReactElement | null {
  const field = useContext(SearchFieldClearContext);
  const isDisabled = field?.isDisabled === true;
  const { pressProps, isPressed } = usePress({
    isDisabled,
    onPress: (event) => {
      props.onPress?.(event);
      field?.clear();
    },
  });
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const { focusableProps, isFocused, isFocusVisible, ref } = useFocusable({
    isDisabled,
    excludeFromTabOrder: true,
    ref: props.ref,
  });
  const values: SearchFieldClearButtonRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isDisabled,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: SEARCH_FIELD_CLEAR_BUTTON_CLASS_NAME,
    defaultChildren: "✕",
  });
  if (field === null || field.isEmpty) return null;
  return createElement(
    "view",
    toIntrinsicProps({
      ...props,
      ...resolved,
      ...pressProps,
      ...hoverProps,
      ...focusableProps,
      role: "button",
      "aria-label": props["aria-label"] ?? "Clear search",
      ref,
    }),
  );
}
