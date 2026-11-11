import type { RefObject } from "react";
import type { DirectHandle, DirectPointerObservation } from "../../../react/index.ts";
import type { DirectKeyEvent } from "../../../direct-events.ts";
import { useInteractOutside } from "./interact-outside.ts";

export interface UseOverlayProps {
  /** The overlay's root element. */
  ref: RefObject<DirectHandle | null>;
  onClose: () => void;
  /** A press outside closes the overlay and is consumed. Default true. */
  isDismissable?: boolean | undefined;
  isKeyboardDismissDisabled?: boolean | undefined;
  /** Chooses which outside presses dismiss; default every one. */
  shouldCloseOnInteractOutside?: ((target: DirectHandle | null) => boolean) | undefined;
}

export interface OverlayResult {
  /** Spread on the overlay root: Escape closes it (and stops there, so only the innermost overlay closes). */
  overlayProps: { onKeyDown: (event: DirectKeyEvent) => void };
}

/** Light dismiss for an open overlay: Escape from inside it, and a press outside it. */
export function useOverlay(props: UseOverlayProps): OverlayResult {
  const { onClose, isDismissable = true, isKeyboardDismissDisabled = false } = props;
  useInteractOutside({
    ref: props.ref,
    isDisabled: !isDismissable,
    onInteractOutside: (event: DirectPointerObservation) => {
      if (props.shouldCloseOnInteractOutside?.(event.target) === false) return;
      event.consume();
      onClose();
    },
  });
  return {
    overlayProps: {
      onKeyDown: (event) => {
        if (event.key.toLowerCase() !== "escape" || isKeyboardDismissDisabled) return;
        event.stopPropagation();
        onClose();
      },
    },
  };
}
