import { createElement, useContext, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { FormStateContext } from "../form/form-context.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePress } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface ButtonRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isPending: boolean;
}

export interface ButtonProps extends RenderProps<ButtonRenderProps> {
  id?: string;
  isDisabled?: boolean;
  /** A pending button keeps focus but ignores presses and reports `isPending`. */
  isPending?: boolean;
  autoFocus?: boolean;
  /** `"submit"` submits and `"reset"` resets the enclosing `Form` on a press; the default `"button"` does neither. */
  type?: "button" | "submit" | "reset";
  excludeFromTabOrder?: boolean;
  /** The name when the children carry no text. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Set by a trigger (menu, select) while its popup is open. */
  "aria-expanded"?: boolean;
  "aria-haspopup"?: "menu" | "listbox" | "dialog" | boolean;
  /** `"combobox"` for a select's trigger. */
  role?: "button" | "combobox";
  onPress?: (event: PressEvent) => void;
  onPressStart?: (event: PressEvent) => void;
  onPressEnd?: (event: PressEvent) => void;
  onPressChange?: (isPressed: boolean) => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Button`: a parent (a dialog, a field) provides props to the buttons below it. */
export const ButtonContext = createSlotContext<ButtonProps, DirectHandle>();

/** Default utilities (theme tokens only; the pressed and hovered shades come from `data-*`, never `active:`). */
export const BUTTON_CLASS_NAME =
  "flex px-2 bg-primary text-primary-foreground data-[hovered]:bg-primary/80 data-[pressed]:bg-primary/60 data-[focus-visible]:underline data-[disabled]:bg-muted data-[disabled]:text-muted-foreground data-[pending]:bg-muted data-[pending]:text-muted-foreground";

/** A pressable control: Enter, Space and a mouse click press it. */
export function Button(props: ButtonProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, ButtonContext);
  const { isDisabled = false, isPending = false, type = "button" } = merged;
  const form = useContext(FormStateContext);
  const { hoverProps, isHovered } = useHover({ ...merged, isDisabled });
  const { pressProps, isPressed } = usePress({
    ...merged,
    isDisabled: isDisabled || isPending,
    onPress: (event) => {
      merged.onPress?.(event);
      if (type === "submit") form?.submit();
      else if (type === "reset") form?.reset();
    },
  });
  const {
    focusableProps,
    ref: focusRef,
    isFocused,
    isFocusVisible,
  } = useFocusable({
    ...merged,
    isDisabled,
    ref,
  });
  const values: ButtonRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isDisabled,
    isPending,
  };
  const resolved = useRenderProps({ ...merged, values, defaultClassName: BUTTON_CLASS_NAME });
  return createElement(
    "view",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-expanded": merged["aria-expanded"],
      "aria-haspopup": merged["aria-haspopup"],
      ...(isPending ? { "aria-disabled": "true" } : {}),
      ...resolved,
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      role: merged.role ?? "button",
      ref: focusRef,
    }),
  );
}
