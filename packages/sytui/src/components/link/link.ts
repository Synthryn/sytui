import { createElement, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "@sytui/react";
import type { DirectKeyEvent } from "../../direct-events.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePress, type PressProps } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface LinkRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  /** The link points at the current location: `aria-current` is set. */
  isCurrent: boolean;
}

export interface LinkProps extends RenderProps<LinkRenderProps> {
  id?: string;
  isDisabled?: boolean;
  autoFocus?: boolean;
  excludeFromTabOrder?: boolean;
  /** Marks the link as the current location (`"page"`, `"step"`, ...); `"false"` unmarks it. */
  "aria-current"?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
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

export const LinkContext = createSlotContext<LinkProps, DirectHandle>();

/** Default utilities (theme tokens only). */
export const LINK_CLASS_NAME =
  "text-primary underline data-[hovered]:text-primary/80 data-[pressed]:text-primary/60 data-[focus-visible]:bg-muted data-[current]:font-bold data-[disabled]:text-muted-foreground";

/**
 * Keeps keyboard presses that came from Enter. The host turns Space into a press from the text
 * route, which no key handler sees, so an Enter key down is the only proof of an Enter press:
 * it arms `armed`, and the press that follows spends it. A Space press arrives unarmed and is dropped.
 */
function enterOnly(
  pressProps: Partial<PressProps>,
  armed: { current: boolean },
): Partial<PressProps> {
  const guard =
    (run: ((event: PressEvent) => void) | undefined, last: boolean) =>
    (event: PressEvent): void => {
      if (event.pointerType === "keyboard") {
        if (!armed.current) return;
        armed.current = armed.current && !last;
      }
      run?.(event);
    };
  const { onPressStart, onPressEnd, onPress } = pressProps;
  return onPress === undefined
    ? pressProps
    : {
        onPressStart: guard(onPressStart, false),
        onPressEnd: guard(onPressEnd, false),
        onPress: guard(onPress, true),
      };
}

/** A pressable `link`: Enter or a click presses it, Space does not. */
export function Link(props: LinkProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, LinkContext);
  const { isDisabled = false } = merged;
  const current = merged["aria-current"];
  const isCurrent = current !== undefined && current !== "false";
  const { hoverProps, isHovered } = useHover({ ...merged, isDisabled });
  const armed = useRef(false);
  const onEnter = (event: DirectKeyEvent): void => {
    armed.current = event.key === "Enter";
  };
  const { pressProps, isPressed } = usePress({ ...merged, isDisabled });
  const {
    focusableProps,
    ref: focusRef,
    isFocused,
    isFocusVisible,
  } = useFocusable({ ...merged, isDisabled, ref });
  const values: LinkRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isDisabled,
    isCurrent,
  };
  const resolved = useRenderProps({ ...merged, values, defaultClassName: LINK_CLASS_NAME });
  return createElement(
    "view",
    toIntrinsicProps({
      id: merged.id,
      "aria-current": current,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      ...(isCurrent ? { "data-current": "true" } : {}),
      ...resolved,
      ...hoverProps,
      ...enterOnly(pressProps, armed),
      ...focusableProps,
      onKeyDownCapture: onEnter,
      role: "link",
      ref: focusRef,
    }),
  );
}
