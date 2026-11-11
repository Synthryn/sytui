import { createElement, useId, useMemo, useRef, type ReactElement, type ReactNode } from "react";
import { useOverlayTriggerState } from "react-stately/useOverlayTriggerState";
import type { OverlayTriggerProps } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext } from "../button/button.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { Provider, provide } from "../shared/slots.ts";
import { OverlayTriggerStateContext } from "./overlay-trigger-state.ts";
import { ModalContext, type ModalOverlayProps } from "../modal/modal-overlay.ts";
import { PopoverContext, type PopoverProps } from "./popover.ts";

export interface DialogTriggerProps extends OverlayTriggerProps {
  children?: ReactNode;
}

/**
 * Connects a trigger `Button` to the `Popover` or `Modal` beside it: the button toggles the shared
 * open state and reports `aria-expanded`, a popover anchors to the button, a modal returns focus
 * to it, and Escape on the button closes an open popover. Owns the open state
 * (`isOpen`/`defaultOpen`/`onOpenChange`).
 */
export function DialogTrigger(props: DialogTriggerProps): ReactElement {
  const state = useOverlayTriggerState(props);
  const triggerRef = useRef<DirectHandle | null>(null);
  const id = useId();
  const triggerProps = useMemo(
    () => ({
      id,
      ref: triggerRef,
      "aria-haspopup": "dialog" as const,
      "aria-expanded": state.isOpen,
      onPress: () => state.toggle(),
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key.toLowerCase() === "escape" && state.isOpen) state.close();
        else event.continuePropagation();
      },
    }),
    [id, state],
  );
  const popoverProps: PopoverProps = { triggerRef, trigger: "DialogTrigger" };
  const modalProps: ModalOverlayProps = { invokerId: id };
  return createElement(
    Provider,
    {
      values: [
        provide(OverlayTriggerStateContext, state),
        provide(ButtonContext, triggerProps),
        provide(PopoverContext, popoverProps),
        provide(ModalContext, modalProps),
      ],
    },
    props.children,
  );
}
