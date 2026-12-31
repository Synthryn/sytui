import { watchHandlerResult } from "../../runtime/handler-result.ts";
import { useEffect, useRef, useState } from "react";
import type { PressEvent } from "./events.ts";
import { useEvent } from "./utils.ts";

/** Declares the web's `onClick` so that the type error for it names the prop that exists. */
export interface NoClickProps {
  /** Not a prop: a press, by pointer, Enter or Space, is `onPress`. */
  onClick?: "SyTUI has no onClick: use onPress";
}

export interface UsePressProps {
  isDisabled?: boolean;
  onPress?: (event: PressEvent) => void;
  onPressStart?: (event: PressEvent) => void;
  onPressEnd?: (event: PressEvent) => void;
  onPressChange?: (isPressed: boolean) => void;
}

export interface PressProps {
  onPressStart: (event: PressEvent) => void;
  onPressEnd: (event: PressEvent) => void;
  onPress: (event: PressEvent) => void;
}

export interface PressResult {
  /** Spread on the host element: it makes the element pressable (focusable, Enter/Space). */
  pressProps: Partial<PressProps>;
  isPressed: boolean;
}

/**
 * Only a mouse press renders as pressed; a key press fires `onPressChange(true)` then `(false)`
 * at once. Disabling mid-press ends the press, and the release no longer presses.
 */
export function usePress(props: UsePressProps): PressResult {
  const { isDisabled = false } = props;
  const [pressed, setPressed] = useState(false);
  const held = useRef<PressEvent | null>(null);
  const onPressStart = useEvent((event: PressEvent): void => {
    held.current = event.pointerType === "mouse" ? event : null;
    watchHandlerResult(props.onPressStart?.(event));
    watchHandlerResult(props.onPressChange?.(true));
    if (event.pointerType === "mouse") setPressed(true);
  });
  const onPressEnd = useEvent((event: PressEvent): void => {
    held.current = null;
    watchHandlerResult(props.onPressEnd?.(event));
    watchHandlerResult(props.onPressChange?.(false));
    setPressed(false);
  });
  const onPress = useEvent((event: PressEvent): void => {
    watchHandlerResult(props.onPress?.(event));
  });
  const cancel = useEvent((): void => {
    const start = held.current;
    if (start === null) return;
    onPressEnd(Object.freeze({ ...start, type: "pressend" }));
  });
  // The host drops the handlers of a disabled element, so the press must end from here.
  useEffect(() => {
    if (isDisabled) cancel();
  }, [isDisabled, cancel]);
  // Nor can the host tell an unmounted element that its press is over.
  useEffect(() => cancel, [cancel]);
  return {
    pressProps: isDisabled ? {} : { onPressStart, onPressEnd, onPress },
    isPressed: pressed && !isDisabled,
  };
}
