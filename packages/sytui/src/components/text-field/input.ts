import { cn } from "../../jsx/class-names.ts";
import {
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  type ReactElement,
  type Ref,
} from "react";
import { useControlledState } from "react-stately/useControlledState";
import type { DirectHandle, DirectWheelEvent } from "../../react/index.ts";
import type { DirectInputCutEvent, DirectPasteEvent } from "../../direct-event-types.ts";
import { isPasswordType } from "../../react/direct/html.ts";
import { focusedAheadOfView, focusStaysPut } from "../../react/direct/public-instance.ts";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { FieldGroupContext, fieldBox, type FieldSize } from "../shared/field-surface.ts";
import { useControl } from "../shared/control.ts";
import { useMergedRefs } from "../shared/utils.ts";
import { useHover, type HoverResult } from "../shared/hover.ts";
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
  size?: FieldSize;
  /** `password` draws a bullet for each character and keeps the value out of copies, the accessibility tree and linear mode. */
  type?: "text" | "password";
  placeholder?: string;
  /** The most UTF-16 units typing and pasting can make the value; a longer value set by the app stays. */
  maxLength?: number;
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
  /** A wheel report over the input; the input claims it, so forward it with `event.scroll` to scroll. */
  onWheel?: (event: DirectWheelEvent) => void;
  /** The whole pasted text, before it is inserted; `preventDefault()` takes the paste over. */
  onPaste?: (event: DirectPasteEvent) => void;
  /** Part of a paste or an insertion did not fit; `preventDefault()` withholds the default notice. */
  onInputCut?: (event: DirectInputCutEvent) => void;
  /** Keep pasted line ends and control characters as they arrive. Pasted bytes are untrusted. */
  rawPaste?: boolean;
  onKeyUp?: (event: KeyboardEvent) => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  onSelectionChange?: (event: SelectionEvent) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /**
   * The popup and its highlighted row: set by a combo box or autocomplete, or by an app that keeps
   * the focus in the field and moves over rows of its own, naming the highlighted one's `id`.
   * Linear mode says that row.
   */
  "aria-expanded"?: boolean;
  "aria-haspopup"?: "listbox" | "menu";
  "aria-controls"?: string;
  "aria-activedescendant"?: string;
  "aria-autocomplete"?: "list" | "none";
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** `anchor` marks the box a lone `Input` draws: a popup hangs under that, not under the text inside it. */
export const InputContext = createSlotContext<
  InputProps & { anchor?: { id?: string | undefined; attach?: Ref<DirectHandle> | undefined } },
  DirectHandle
>();

/** The text of a field, as wide as its box leaves, in the box's colour; the box is `fieldBox`, drawn here or by a `Group`. */
const BARE_INPUT = "block flex-1 min-w-[8ch] text-start data-[disabled]:text-muted-foreground";

const INPUT_EXTRA = [
  "value",
  "defaultValue",
  "placeholder",
  "multiline",
  "wordWrap",
  "readOnly",
  "inputMask",
  "maxLength",
] as const;

/** Keys the handler ignores must still reach ancestors (Escape, shortcuts, Tab). */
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

interface InputElementOptions {
  multiline: boolean;
  wordWrap?: boolean;
  defaultClassName: string;
  /** The box fills with the ring colour while focused. */
  focusFills?: boolean;
  /** A box drawn around the text takes the pointer, so that hovering its padding counts. */
  boxed?: boolean;
}

export function useInputElement(
  props: InputProps,
  ref: Ref<DirectHandle> | undefined,
  options: InputElementOptions,
): ReactElement {
  return useInputParts(props, ref, options).element;
}

/** The text element, and its state for a box drawn around it. */
function useInputParts(
  props: InputProps,
  ref: Ref<DirectHandle> | undefined,
  options: InputElementOptions,
): {
  element: ReactElement;
  values: InputRenderProps;
  /** For the box around a `boxed` text. */
  hoverProps: HoverResult["hoverProps"];
} {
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
    // The placeholder is the input's own text: muted, unless the fill of a focused or invalid box
    // has to carry it.
    defaultClassName:
      value === "" &&
      props.placeholder !== undefined &&
      !(options.focusFills && (isFocused || isInvalid))
        ? cn(options.defaultClassName, "text-muted-foreground")
        : options.defaultClassName,
    hasCaret: true,
  });
  const element = createElement(
    "input",
    toIntrinsicProps(
      {
        ...props,
        ...resolved,
        ...(options.boxed ? {} : hoverProps),
        ...focusableProps,
        // Always controlled: the host applies an uncontrolled edit only where the app wires it. A
        // read-only input never reports an edit, so the host puts an attempt back.
        value,
        defaultValue: undefined,
        onChange: isReadOnly ? undefined : setValue,
        multiline: options.multiline ? true : undefined,
        wordWrap: options.multiline && options.wordWrap === false ? false : undefined,
        readOnly: isReadOnly ? true : undefined,
        inputMask: isPasswordType(props.type) ? true : undefined,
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
  return { element, values, hoverProps };
}

/** `focus` moves the focus to the element `target` is attached to. */
function useFocusOnPress() {
  const target = useRef<DirectHandle | null>(null);
  const focus = useCallback(() => target.current?.focus(), []);
  return { target, focus };
}

export function Input(props: InputProps): ReactElement {
  const [merged, ref] = useContextProps(continuingKeys(props), InputContext);
  const grouped = useContext(FieldGroupContext);
  const control = useControl(merged.size);
  const press = useFocusOnPress();
  const { anchor, ...rest } = merged;
  const { className, style, ...own } = rest;
  const text = useInputParts(grouped ? rest : own, useMergedRefs<DirectHandle>(press.target, ref), {
    multiline: false,
    defaultClassName: BARE_INPUT,
    focusFills: control.drawing === "cells" && control.size === "small",
    boxed: !grouped,
  });
  // Focus reveals the text row alone: a box of its own is scrolled into view whole, unless the
  // focus was given without scrolling.
  const boxed = useRef<DirectHandle | null>(null);
  const attach = useMergedRefs<DirectHandle>(boxed, anchor?.attach);
  useEffect(() => {
    const field = press.target.current;
    if (text.values.isFocused && !focusStaysPut(field) && !focusedAheadOfView(field))
      boxed.current?.scrollIntoView({ block: "nearest" });
  }, [text.values.isFocused, press.target]);
  const box = useRenderProps<InputRenderProps>({
    className,
    style,
    children: text.element,
    defaultClassName: `min-w-[12ch] ${fieldBox(control, "focus-within")}`,
    hasCaret: true,
    values: text.values,
  });
  // A press on the padding lands in the text, as in a browser.
  if (grouped) return text.element;
  return createElement("div", {
    ...toIntrinsicProps({
      ...box,
      id: anchor?.id,
      ref: attach,
      ...text.hoverProps,
      // An author's `valid:`, `invalid:`, `required:` and `optional:` classes are on the box.
      "aria-invalid": text.values.isInvalid,
      "aria-required": text.values.isRequired,
    }),
    onPointerDown: press.focus,
  });
}
