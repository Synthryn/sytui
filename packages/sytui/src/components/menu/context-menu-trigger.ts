import { watchHandlerProps } from "../../handler-errors.ts";
import { createElement, useId, useState, type ReactElement, type ReactNode } from "react";
import type { OverlayTriggerProps } from "react-stately";
import type { DirectKeyEvent, DirectPointerEvent } from "../../direct-event-types.ts";
import type { DirectRect } from "../../react/index.ts";
import { OverlayTriggerStateContext, TabDismissContext } from "../popover/overlay-trigger-state.ts";
import { PopoverContext, type PopoverProps } from "../popover/popover.ts";
import { flattenChildren } from "../shared/collections/index.ts";
import { inNestedOverlay } from "../shared/focus-scope.ts";
import { useMenuTriggerState } from "../shared/lazy-stately.ts";
import { Provider, provide } from "../shared/slots.ts";
import { useHandleRef } from "../shared/utils.ts";
import { MenuContext, type MenuProps } from "./menu.ts";
import { RootMenuTriggerStateContext } from "./menu-state.ts";

export interface ContextMenuTriggerProps extends OverlayTriggerProps {
  /** The element the menu belongs to, then the `Popover` holding the `Menu`. */
  children: ReactNode;
  /** The class of the box around the element. */
  className?: string;
  isDisabled?: boolean;
}

/** A cell rectangle relative to the box around the element. */
interface Anchor {
  readonly left: number;
  readonly top: number;
  readonly height: number;
}

/**
 * Opens a `Menu` for an element: at the pointer on a secondary press, and at the focused element on
 * Shift+F10 or the Menu key. Its first child is the element, its second the `Popover` with the
 * `Menu`. Focus returns to where it was when the menu closes.
 */
export function ContextMenuTrigger(given: ContextMenuTriggerProps): ReactElement {
  const props = watchHandlerProps(given);
  const state = useMenuTriggerState(props);
  const box = useHandleRef();
  const anchorRef = useHandleRef();
  const id = useId();
  const [anchor, setAnchor] = useState<Anchor>({ left: 0, top: 0, height: 1 });
  const [element, popover] = flattenChildren(props.children);
  if (element === undefined || popover === undefined) {
    throw new Error("<ContextMenuTrigger> needs an element first and a <Popover> second.");
  }
  const openAt = (at: DirectRect, strategy: "first" | null): void => {
    const origin = box.current?.getRect();
    if (origin === undefined || origin === null) return;
    setAnchor({ left: at.column - origin.column, top: at.row - origin.row, height: at.height });
    state.open(strategy);
  };
  const popoverProps: PopoverProps = {
    triggerRef: anchorRef,
    trigger: "MenuTrigger",
    placement: "bottom start",
  };
  const menuProps: MenuProps<never> = {
    "aria-labelledby": id,
    autoFocus: state.focusStrategy ?? true,
    onClose: state.close,
  };
  return createElement(
    "div",
    {
      id,
      ref: box,
      className: `relative flex flex-col ${props.className ?? ""}`,
      ...(props.isDisabled === true
        ? {}
        : {
            // A dialog or menu drawn over the area is not the area: its clicks and keys are its own.
            onContextMenu: (event: DirectPointerEvent): void => {
              if (inNestedOverlay(box.current, event.target)) return;
              openAt({ column: event.column, row: event.row, width: 1, height: 1 }, null);
            },
            onKeyDown: (event: DirectKeyEvent): void => {
              if (inNestedOverlay(box.current, event.target)) return;
              const key = event.key.toLowerCase();
              const menuKey =
                key === "menu" || (key === "f10" && event.modifiers.includes("shift"));
              const rect = menuKey ? event.target.getRect() : null;
              if (rect === null) return;
              event.preventDefault();
              event.stopPropagation();
              openAt(rect, "first");
            },
          }),
    },
    element,
    createElement("span", {
      id: `${id}-anchor`,
      ref: anchorRef,
      "aria-hidden": true,
      className: "absolute pointer-events-none",
      style: {
        left: `${String(anchor.left)}ch`,
        top: `${String(anchor.top * 16)}px`,
        width: "1ch",
        height: `${String(anchor.height * 16)}px`,
      },
    }),
    createElement(
      Provider,
      {
        values: [
          provide(OverlayTriggerStateContext, state),
          provide(RootMenuTriggerStateContext, state),
          provide(TabDismissContext, { trigger: anchorRef, close: state.close }),
          provide(PopoverContext, popoverProps),
          provide(MenuContext, menuProps),
        ],
      },
      popover,
    ),
  );
}
