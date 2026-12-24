import { watchHandlerResult } from "../../handler-errors.ts";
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

/** A hover handler alone makes an element neither focusable nor pressable. */
export function useHover(props: UseHoverProps): HoverResult {
  const { isDisabled = false } = props;
  const [hovered, setHovered] = useState(false);
  const onHoverStart = useEvent((event: StateEvent): void => {
    watchHandlerResult(props.onHoverStart?.(event));
    watchHandlerResult(props.onHoverChange?.(true));
    setHovered(true);
  });
  const onHoverEnd = useEvent((event: StateEvent): void => {
    watchHandlerResult(props.onHoverEnd?.(event));
    watchHandlerResult(props.onHoverChange?.(false));
    setHovered(false);
  });
  if (isDisabled && hovered) setHovered(false);
  return {
    hoverProps: isDisabled ? {} : { onHoverStart, onHoverEnd },
    isHovered: hovered && !isDisabled,
  };
}
