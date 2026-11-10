import { useState } from "react";
import type { StateEvent } from "./events.ts";
import { useEvent } from "./utils.ts";

export interface UseHoverProps {
  isDisabled?: boolean;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
}

export interface HoverResult {
  hoverProps: {
    onHoverStart?: (event: StateEvent) => void;
    onHoverEnd?: (event: StateEvent) => void;
  };
  isHovered: boolean;
}

/**
 * Pointer hover over `onHoverStart`/`onHoverEnd`. The host reports hover only for the element
 * under the pointer and its ancestors that listen; a disabled element never reports it.
 * A hover handler alone does not make an element focusable or pressable.
 */
export function useHover(props: UseHoverProps): HoverResult {
  const { isDisabled = false } = props;
  const [hovered, setHovered] = useState(false);
  const onHoverStart = useEvent((event: StateEvent): void => {
    props.onHoverStart?.(event);
    props.onHoverChange?.(true);
    setHovered(true);
  });
  const onHoverEnd = useEvent((event: StateEvent): void => {
    props.onHoverEnd?.(event);
    props.onHoverChange?.(false);
    setHovered(false);
  });
  if (isDisabled && hovered) setHovered(false);
  return {
    hoverProps: isDisabled ? {} : { onHoverStart, onHoverEnd },
    isHovered: hovered && !isDisabled,
  };
}
