import { createElement, useContext, type ReactElement, type Ref } from "react";
import { useControlledState } from "react-stately/useControlledState";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import {
  FIELD_SIZE_CLASS_NAMES,
  FieldGroupContext,
  GROUPED_SIZE_CLASS_NAMES,
  fieldSurface,
  useFieldSize,
  type FieldSize,
} from "../shared/field-surface.ts";
import { useHover } from "../shared/hover.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface InputRenderProps extends RenderValues {
  isHovered: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
}

/** Caret and selection of an input, in UTF-16 offsets. */
export interface SelectionEvent {
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export interface InputProps extends RenderProps<InputRenderProps> {
  id?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  /** The height and side padding of the default styling. */
  size?: FieldSize;
  placeholder?: string;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  autoFocus?: boolean;
  excludeFromTabOrder?: boolean;
  role?: string;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  onSelectionChange?: (event: SelectionEvent) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Set by a combo box or autocomplete: the popup and the item the collection's virtual focus is on. */
  "aria-expanded"?: boolean;
  "aria-haspopup"?: "listbox" | "menu";
  "aria-controls"?: string;
  "aria-activedescendant"?: string;
  "aria-autocomplete"?: "list" | "none";
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Input`: a field provides the value, `onChange` and the aria wiring. */
export const InputContext = createSlotContext<InputProps, DirectHandle>();

const inputSurface = (size: FieldSize): string =>
  `min-w-[12ch] ${fieldSurface("focused", size)} ${FIELD_SIZE_CLASS_NAMES[size]}`;

/** Inside a `Group` that draws the surface: only the text, as wide as the group leaves. */
const GROUPED_INPUT = "flex-1 min-w-[8ch] text-foreground data-[disabled]:text-muted-foreground";

/** Default utilities at the default size (theme tokens only). */

/** The host `input` props that are not `aria-*`/handlers (`toIntrinsicProps` allow-list extras). */
const INPUT_EXTRA = [
  "value",
  "defaultValue",
  "placeholder",
  "multiline",
  "wordWrap",
  "readOnly",
] as const;

/**
 * A text input does not own the keys its caller's handler ignores: Escape, shortcuts and Tab must
 * still reach ancestors. The handler can still `stopPropagation()` or `preventDefault()` explicitly.
 */
export function continuingKeys<P extends { onKeyDown?: (event: KeyboardEvent) => void }>(
  props: P,
): P {
  const handler = props.onKeyDown;
  if (handler === undefined) return props;
  return {
    ...props,
    onKeyDown: (event: KeyboardEvent) => {
      event.continuePropagation();
      handler(event);
    },
  };
}

/**
 * The one implementation of a native text input element, shared by `Input` and `TextArea`.
 * The caller merges its context first; `multiline` selects the host's multi-line editing.
 */
export function useInputElement(
  props: InputProps,
  ref: Ref<DirectHandle> | undefined,
  options: { multiline: boolean; wordWrap?: boolean; defaultClassName: string },
): ReactElement {
  const [value, setValue] = useControlledState(
    props.value,
    props.defaultValue ?? "",
    props.onChange,
  );
  const { isDisabled = false, isInvalid = false, isReadOnly = false, isRequired = false } = props;
  const { hoverProps, isHovered } = useHover({
    isDisabled,
    ...(props.onHoverStart === undefined ? {} : { onHoverStart: props.onHoverStart }),
    ...(props.onHoverEnd === undefined ? {} : { onHoverEnd: props.onHoverEnd }),
    ...(props.onHoverChange === undefined ? {} : { onHoverChange: props.onHoverChange }),
  });
  const {
    focusableProps,
    isFocused,
    isFocusVisible,
    ref: focusRef,
  } = useFocusable({
    isDisabled,
    ref,
    ...(props.autoFocus === undefined ? {} : { autoFocus: props.autoFocus }),
    ...(props.excludeFromTabOrder === undefined
      ? {}
      : { excludeFromTabOrder: props.excludeFromTabOrder }),
    ...(props.onFocus === undefined ? {} : { onFocus: props.onFocus }),
    ...(props.onBlur === undefined ? {} : { onBlur: props.onBlur }),
    ...(props.onFocusChange === undefined ? {} : { onFocusChange: props.onFocusChange }),
    ...(props.onKeyDown === undefined ? {} : { onKeyDown: props.onKeyDown }),
    ...(props.onKeyUp === undefined ? {} : { onKeyUp: props.onKeyUp }),
  });
  const values: InputRenderProps = {
    isHovered,
    isFocused,
    isFocusVisible,
    isDisabled,
    isInvalid,
    isReadOnly,
    isRequired,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: options.defaultClassName,
    hasCaret: true,
  });
  return createElement(
    "input",
    toIntrinsicProps(
      {
        ...props,
        ...resolved,
        ...hoverProps,
        ...focusableProps,
        // Always controlled: the host applies an uncontrolled edit only where the app wires it. A
        // read-only input never reports an edit, so the host puts an attempt back.
        value,
        defaultValue: undefined,
        onChange: isReadOnly ? undefined : setValue,
        multiline: options.multiline ? true : undefined,
        wordWrap: options.multiline && options.wordWrap ? true : undefined,
        readOnly: isReadOnly ? true : undefined,
        isInvalid: isInvalid ? true : undefined,
        // Both always published: `valid:` and `optional:` match on the explicit `false`.
        "aria-invalid": isInvalid,
        "aria-readonly": isReadOnly ? true : undefined,
        "aria-required": isRequired,
        ref: focusRef,
      },
      INPUT_EXTRA,
    ),
  );
}

/** A single-line text input. Inside a `TextField` or `SearchField` it takes its value, validation and naming from the field. */
export function Input(props: InputProps): ReactElement {
  const [merged, ref] = useContextProps(continuingKeys(props), InputContext);
  const size = useFieldSize(merged.size);
  const defaultClassName = useContext(FieldGroupContext)
    ? `${GROUPED_INPUT} ${GROUPED_SIZE_CLASS_NAMES[size]}`
    : inputSurface(size);
  return useInputElement(merged, ref, { multiline: false, defaultClassName });
}
