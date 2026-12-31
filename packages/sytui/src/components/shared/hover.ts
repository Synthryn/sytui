import { watchHandlerResult } from "../../runtime/handler-result.ts";
import { useEffect, useRef, useState } from "react";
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
  const hovering = useRef<StateEvent | null>(null);
  const onHoverStart = useEvent((event: StateEvent): void => {
    hovering.current = event;
    watchHandlerResult(props.onHoverStart?.(event));
    watchHandlerResult(props.onHoverChange?.(true));
    setHovered(true);
  });
  const onHoverEnd = useEvent((event: StateEvent): void => {
    hovering.current = null;
    watchHandlerResult(props.onHoverEnd?.(event));
    watchHandlerResult(props.onHoverChange?.(false));
    setHovered(false);
  });
  // The host drops the handlers of a disabled element, so the hover must end from here.
  useEffect(() => {
    const start = hovering.current;
    if (isDisabled && start !== null) {
      onHoverEnd(Object.freeze({ ...start, type: "hoverend" }));
    }
  }, [isDisabled, onHoverEnd]);
  return {
    hoverProps: isDisabled ? {} : { onHoverStart, onHoverEnd },
    isHovered: hovered && !isDisabled,
  };
}
