import { useEffect, useRef, useState } from "react";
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
 * element ends the press without `onPress`. A disabled element is not pressable: disabling
 * it mid-press ends the press (`onPressEnd`, `onPressChange(false)`) and the release no longer presses.
 */
export function usePress(props: UsePressProps): PressResult {
  const { isDisabled = false } = props;
  const [pressed, setPressed] = useState(false);
  const held = useRef<PressEvent | null>(null);
  const onPressStart = useEvent((event: PressEvent): void => {
    held.current = event.pointerType !== "keyboard" ? event : null;
    props.onPressStart?.(event);
    props.onPressChange?.(true);
    if (event.pointerType !== "keyboard") setPressed(true);
  });
  const onPressEnd = useEvent((event: PressEvent): void => {
    held.current = null;
    props.onPressEnd?.(event);
    props.onPressChange?.(false);
    setPressed(false);
  });
  const onPress = useEvent((event: PressEvent): void => props.onPress?.(event));
  const cancel = useEvent((): void => {
    const start = held.current;
    if (start === null) return;
    onPressEnd(Object.freeze({ ...start, type: "pressend" }));
  });
  // The host drops the handlers of a disabled element, so the press must end from here.
  useEffect(() => {
    if (isDisabled) cancel();
  }, [isDisabled, cancel]);
  return {
    pressProps: isDisabled ? {} : { onPressStart, onPressEnd, onPress },
    isPressed: pressed && !isDisabled,
  };
}
