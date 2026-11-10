import { useState } from "react";
import type { PressEvent } from "./events.ts";
import { useEvent } from "./utils.ts";

export interface UsePressProps {
  isDisabled?: boolean;
  onPress?: (event: PressEvent) => void;
  onPressStart?: (event: PressEvent) => void;
  onPressEnd?: (event: PressEvent) => void;
  /** Called with `true` on press start and `false` on press end. */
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
 * Press state over the host's `onPressStart`/`onPressEnd`/`onPress`. A mouse press is pressed
 * from button down to release; a keyboard press (Enter/Space) is instant, so it fires
 * `onPressChange(true)` then `(false)` without a pressed render. A release away from the
 * element ends the press without `onPress`. A disabled element is not pressable.
 */
export function usePress(props: UsePressProps): PressResult {
  const { isDisabled = false } = props;
  const [pressed, setPressed] = useState(false);
  const onPressStart = useEvent((event: PressEvent): void => {
    props.onPressStart?.(event);
    props.onPressChange?.(true);
    if (event.pointerType === "mouse") setPressed(true);
  });
  const onPressEnd = useEvent((event: PressEvent): void => {
    props.onPressEnd?.(event);
    props.onPressChange?.(false);
    setPressed(false);
  });
  const onPress = useEvent((event: PressEvent): void => props.onPress?.(event));
  // A press cannot end on an element that became disabled mid-press.
  if (isDisabled && pressed) setPressed(false);
  return {
    pressProps: isDisabled ? {} : { onPressStart, onPressEnd, onPress },
    isPressed: pressed && !isDisabled,
  };
}
