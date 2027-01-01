import type { RefObject } from "react";
import type { DirectHandle, DirectPointerObservation } from "../../../react/index.ts";
import type { DirectKeyEvent } from "../../../direct-event-types.ts";
import { scopeDismissals } from "../../../direct-event-records.ts";
import { useEarlyEscape } from "./early-escape.ts";
import { useInteractOutside } from "./interact-outside.ts";

export interface UseOverlayProps {
  ref: RefObject<DirectHandle | null>;
  onClose: () => void;
  /** A press outside closes the overlay and is consumed. Default true. */
  isDismissable?: boolean | undefined;
  isKeyboardDismissDisabled?: boolean | undefined;
  /** Chooses which outside presses dismiss; default every one. */
  shouldCloseOnInteractOutside?: ((target: DirectHandle | null) => boolean) | undefined;
  /** The overlay is a modal scope of its own: Escape also reaches the host, which closes that scope at once and returns focus while an exit animation still plays. */
  ownsModalScope?: boolean | undefined;
  /** Whether the overlay is open and has yet to take the focus: Escape closes it then too. */
  awaitsFocus: () => boolean;
}

export interface OverlayResult {
  /** Spread on the overlay root: Escape closes it (and stops there, so only the innermost overlay closes). */
  overlayProps: { onKeyDown: (event: DirectKeyEvent) => void };
}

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
  useEarlyEscape({
    ref: props.ref,
    isDisabled: isKeyboardDismissDisabled,
    isWaiting: props.awaitsFocus,
    onEscape: onClose,
  });
  return {
    overlayProps: {
      onKeyDown: (event) => {
        if (event.key.toLowerCase() !== "escape" || isKeyboardDismissDisabled) return;
        event.stopPropagation();
        // An overlay without a scope of its own consumes the key: the host must not pop the modal scope below it.
        if (props.ownsModalScope === true) scopeDismissals.add(event);
        else event.preventDefault();
        onClose();
      },
    },
  };
}
