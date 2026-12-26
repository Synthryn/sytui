import { watchHandlerProps } from "../../handler-errors.ts";
import { createElement, useId, type ReactElement, type ReactNode } from "react";
import { useMenuTriggerState } from "../shared/lazy-stately.ts";
import type { OverlayTriggerProps } from "react-stately";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { OverlayTriggerStateContext, TabDismissContext } from "../popover/overlay-trigger-state.ts";
import { PopoverContext, type PopoverProps } from "../popover/popover.ts";
import type { KeyboardEvent, PressEvent } from "../shared/events.ts";
import { Provider, provide } from "../shared/slots.ts";
import { MenuContext, type MenuProps } from "./menu.ts";
import { RootMenuTriggerStateContext } from "./menu-state.ts";
import { useHandleRef } from "../shared/utils.ts";

export interface MenuTriggerProps extends OverlayTriggerProps {
  /** A `Button`, then the `Popover` holding the `Menu`. */
  children?: ReactNode;
}

/**
 * Connects a trigger `Button` to the `Popover` and `Menu` beside it: a press toggles the menu
 * (a key press focuses its first item), ArrowDown and ArrowUp on the button open it at the first
 * and last item, and the button reports `aria-expanded`. Owns the open state
 * (`isOpen`/`defaultOpen`/`onOpenChange`); focus returns to the button when the menu closes.
 */
export function MenuTrigger(given: MenuTriggerProps): ReactElement {
  const props = watchHandlerProps(given);
  const state = useMenuTriggerState(props);
  const triggerRef = useHandleRef();
  const id = useId();
  const triggerProps: ButtonProps & { ref: typeof triggerRef } = {
    id,
    ref: triggerRef,
    "aria-haspopup": "menu",
    "aria-expanded": state.isOpen,
    onPress: (event: PressEvent) => state.toggle(event.pointerType === "keyboard" ? "first" : null),
    onKeyDown: (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === "escape" && state.isOpen) state.close();
      else if (key === "arrowdown" || key === "arrowup") {
        event.preventDefault();
        state.open(key === "arrowdown" ? "first" : "last");
      } else event.continuePropagation();
    },
  };
  const popoverProps: PopoverProps = {
    triggerRef,
    trigger: "MenuTrigger",
    placement: "bottom start",
  };
  const menuProps: MenuProps<never> = {
    "aria-labelledby": id,
    autoFocus: state.focusStrategy ?? true,
    onClose: state.close,
  };
  return createElement(
    Provider,
    {
      values: [
        provide(OverlayTriggerStateContext, state),
        provide(RootMenuTriggerStateContext, state),
        provide(TabDismissContext, { trigger: triggerRef, close: state.close }),
        provide(ButtonContext, triggerProps),
        provide(PopoverContext, popoverProps),
        provide(MenuContext, menuProps),
      ],
    },
    props.children,
  );
}
