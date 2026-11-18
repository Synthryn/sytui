import { createElement, useContext, type ReactElement, type ReactNode, type Ref } from "react";
import { useNoColorBrackets } from "../shared/no-color-brackets.ts";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { FormStateContext } from "../form/form-context.ts";
import { useFocusable } from "../shared/focus.ts";
import { useFieldSize } from "../shared/field-surface.ts";
import { CONTROL_PADDING, useHitTarget, type ControlSize } from "../shared/sizing.ts";
import { useHover } from "../shared/hover.ts";
import { usePress } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

/** A pending button keeps its label and width: the spinner turns in the left padding, over no text; quarter-turn steps keep the engine from waking every frame. */
function pendingContent(label: ReactNode): ReactNode[] {
  return [
    label,
    createElement(
      "div",
      { key: "spinner", className: "absolute inset-y-0 left-0 flex items-center" },
      createElement("span", { className: "animate-[spin_1s_steps(4,end)_infinite]" }, "◜"),
    ),
  ];
}

export interface ButtonRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isPending: boolean;
}

type ButtonVariant = "primary" | "secondary" | "destructive" | "quiet";

/** `"sm"` is one row tall; `"lg"` adds a row above and below its label, like a button on a web page. */
export type ButtonSize = ControlSize;

export interface ButtonProps extends RenderProps<ButtonRenderProps> {
  id?: string;
  isDisabled?: boolean;
  /** A pending button keeps focus but ignores presses and reports `isPending`. */
  isPending?: boolean;
  autoFocus?: boolean;
  /** The emphasis of the default styling: a filled main action, a lower-emphasis fill, a destructive fill, or no fill until hovered. */
  variant?: ButtonVariant;
  /** The height and side padding of the default styling. */
  size?: ButtonSize;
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

/** Shared by every variant: as wide as its label, rounded where pixels allow, a ring on keyboard focus. */
const BUTTON_BASE =
  "flex w-fit shrink-0 rounded-lg data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring data-[disabled]:bg-muted data-[disabled]:text-muted-foreground data-[pending]:bg-muted data-[pending]:text-muted-foreground";

/** Default utilities of each variant (theme tokens only; the pressed and hovered shades come from `data-*`, never `active:`). */
export const BUTTON_VARIANT_CLASS_NAMES: Readonly<Record<ButtonVariant, string>> = Object.freeze({
  primary: `${BUTTON_BASE} bg-primary text-primary-foreground data-[hovered]:bg-primary/85 data-[hovered]:text-primary-foreground data-[pressed]:bg-primary/70 data-[pressed]:text-primary-foreground`,
  secondary: `${BUTTON_BASE} bg-secondary text-secondary-foreground data-[hovered]:bg-secondary/80 data-[hovered]:text-secondary-foreground data-[pressed]:bg-secondary/60 data-[pressed]:text-secondary-foreground`,
  destructive: `${BUTTON_BASE} bg-destructive text-destructive-foreground data-[hovered]:bg-destructive/85 data-[hovered]:text-destructive-foreground data-[pressed]:bg-destructive/70 data-[pressed]:text-destructive-foreground`,
  quiet: `${BUTTON_BASE} text-foreground data-[hovered]:bg-secondary data-[pressed]:bg-muted`,
});

/** Padding of each size: vertical padding comes in whole rows. */
export const BUTTON_SIZE_CLASS_NAMES: Readonly<Record<ButtonSize, string>> = Object.freeze({
  sm: CONTROL_PADDING.sm,
  md: `${CONTROL_PADDING.md} font-medium`,
  lg: `${CONTROL_PADDING.lg} font-medium`,
});

/** A quiet small button draws only its glyph, so its box is the 48 px hit target around it. */
const buttonHitTarget = (variant: ButtonVariant, size: ButtonSize, target: string): string =>
  variant === "quiet" && size === "sm" ? ` justify-center ${target}` : "";

/** Default utilities of the default (`primary`) variant at the default size. */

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
  const size = useFieldSize(merged.size);
  const hit = useHitTarget();
  const variant = merged.variant ?? "primary";
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: `${BUTTON_VARIANT_CLASS_NAMES[variant]} ${BUTTON_SIZE_CLASS_NAMES[size]}${buttonHitTarget(variant, size, hit.glyph)}${isPending ? " relative" : ""}`,
  });
  const { children, ...rest } = resolved;
  const labelled = useNoColorBrackets(children);
  return createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-expanded": merged["aria-expanded"],
      "aria-haspopup": merged["aria-haspopup"],
      ...(isPending ? { "aria-disabled": "true", "aria-busy": "true" } : {}),
      ...rest,
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      role: merged.role ?? "button",
      ref: focusRef,
    }),
    isPending ? pendingContent(labelled) : labelled,
  );
}
