import { createElement, useId, useMemo, useRef, type ReactElement, type ReactNode } from "react";
import { useOverlayTriggerState, type OverlayTriggerProps } from "react-stately";
import type { DirectHandle } from "@sytui/react";
import { ButtonContext } from "../button/button.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { Provider, provide } from "../shared/slots.ts";
import { OverlayTriggerStateContext } from "./overlay-trigger-state.ts";
import { PopoverContext, type PopoverProps } from "./popover.ts";

export interface DialogTriggerProps extends OverlayTriggerProps {
  children?: ReactNode;
}

/**
 * Connects a trigger `Button` to the `Popover` beside it: the button toggles the shared open state,
 * the popover anchors to the button, and Escape on the button closes an open popover. Owns the open
 * state (`isOpen`/`defaultOpen`/`onOpenChange`).
 */
export function DialogTrigger(props: DialogTriggerProps): ReactElement {
  const state = useOverlayTriggerState(props);
  const triggerRef = useRef<DirectHandle | null>(null);
  const id = useId();
  const triggerProps = useMemo(
    () => ({
      id,
      ref: triggerRef,
      onPress: () => state.toggle(),
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key.toLowerCase() === "escape" && state.isOpen) state.close();
        else event.continuePropagation();
      },
    }),
    [id, state],
  );
  const popoverProps: PopoverProps = { triggerRef, trigger: "DialogTrigger" };
  return createElement(
    Provider,
    {
      values: [
        provide(OverlayTriggerStateContext, state),
        provide(ButtonContext, triggerProps),
        provide(PopoverContext, popoverProps),
      ],
    },
    props.children,
  );
}
