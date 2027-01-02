import { watchHandlerProps } from "../../handler-errors.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useContext,
  useEffect,
  useId,
  useRef,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import type { OverlayTriggerProps } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { startTimer, type Timer } from "../../runtime/timers.ts";
import { ButtonContext } from "../button/button.ts";
import { LinkContext } from "../link/link.ts";
import type { StateEvent } from "../shared/events.ts";
import { useOverlayTriggerState } from "../shared/lazy-stately.ts";
import { Provider, provide } from "../shared/slots.ts";
import { useEvent, useHandleRef } from "../shared/utils.ts";
import { ToggleButtonContext } from "../toggle-button/toggle-button.ts";
import { mergeTrigger, useDismiss, type TriggerProps } from "../tooltip/tooltip-trigger.ts";
import { HoverCardContext, type HoverCardTriggerValue } from "./hover-card-context.ts";

const DEFAULT_HOVER_CARD_DELAY = 700;
/** Time for the pointer to travel from the trigger onto the card. */
const DEFAULT_HOVER_CARD_CLOSE_DELAY = 300;

export interface HoverCardTriggerProps extends OverlayTriggerProps {
  /** Milliseconds of hover or keyboard focus before the card shows. Default 700. */
  delay?: number;
  /** Milliseconds it stays after the pointer and focus have left both. Default 300. */
  closeDelay?: number;
  isDisabled?: boolean;
  /** A trigger (`Link`, `Button` or `ToggleButton`), then the `HoverCard`. */
  children?: ReactNode;
}

/** Why the card is wanted: it closes once none of these holds. */
type Hold = "trigger-hover" | "trigger-focus" | "card-hover" | "card-focus";

/** Gives a card's focus back; the page stays where it is. */
const returnFocus = (ref: RefObject<DirectHandle | null>): void =>
  ref.current?.focus({ preventScroll: true });

/**
 * Shows the `HoverCard` beside its trigger while the trigger or the card is pointed at or has
 * keyboard focus; Escape and scrolling the trigger away close it.
 */
export function HoverCardTrigger(given: HoverCardTriggerProps): ReactElement {
  const props = watchHandlerProps(given);
  const isDisabled = props.isDisabled === true;
  const open = useOverlayTriggerState(props);
  const triggerRef = useHandleRef();
  const id = useId();
  const cardId = useId();
  const holds = useRef(new Set<Hold>());
  const timer = useRef<Timer | null>(null);
  /** Focus is on its way back to the trigger from a dismissed card: it does not reopen it. */
  const returning = useRef(false);
  const setOpen = useEvent((isOpen: boolean): void => open.setOpen(isOpen));
  const schedule = (isOpen: boolean): void => {
    timer.current?.cancel();
    if (isOpen === open.isOpen) return;
    const delay = isOpen
      ? (props.delay ?? DEFAULT_HOVER_CARD_DELAY)
      : (props.closeDelay ?? DEFAULT_HOVER_CARD_CLOSE_DELAY);
    timer.current = startTimer(() => setOpen(isOpen), delay);
  };
  const enter = useEvent((hold: Hold): void => {
    holds.current.add(hold);
    if (!isDisabled) schedule(true);
  });
  const leave = useEvent((hold: Hold): void => {
    holds.current.delete(hold);
    if (holds.current.size === 0) schedule(false);
  });
  const onTriggerFocus = useEvent((event: StateEvent): void => {
    if (returning.current) {
      returning.current = false;
      holds.current.add("trigger-focus");
    } else if (event.focusVisible === true) enter("trigger-focus");
  });
  const dropCardHolds = (): void => {
    holds.current.delete("card-hover");
    holds.current.delete("card-focus");
  };
  const dismiss = useEvent((): void => {
    timer.current?.cancel();
    if (holds.current.has("card-focus")) {
      returning.current = true;
      returnFocus(triggerRef);
    }
    dropCardHolds();
    open.close();
  });
  useEffect(() => () => timer.current?.cancel(), []);
  useEffect(() => {
    if (!open.isOpen) {
      // Closed by the app with focus inside: the popover hands the focus back to the trigger,
      // which must count as a return and not as new keyboard focus.
      if (holds.current.has("card-focus")) returning.current = true;
      dropCardHolds();
    } else if (isDisabled) dismiss();
  });
  useDismiss(triggerRef, { isOpen: open.isOpen, close: dismiss });
  const buttonOuter = useContext(ButtonContext);
  const toggleOuter = useContext(ToggleButtonContext);
  const linkOuter = useContext(LinkContext);
  const triggerProps: TriggerProps = omitUndefined({
    id,
    ref: triggerRef,
    "aria-describedby": open.isOpen ? cardId : undefined,
    onHoverStart: () => enter("trigger-hover"),
    onHoverEnd: () => leave("trigger-hover"),
    onFocus: onTriggerFocus,
    onBlur: () => leave("trigger-focus"),
  });
  const value: HoverCardTriggerValue = {
    isOpen: open.isOpen,
    cardId,
    triggerRef,
    dismiss,
    cardProps: {
      onHoverStart: () => enter("card-hover"),
      onHoverEnd: () => leave("card-hover"),
      // A press in the card focuses it without keeping it open once the pointer has left.
      onFocusWithin: (event) => {
        if (event.focusVisible === true) enter("card-focus");
      },
      onBlurWithin: () => leave("card-focus"),
    },
  };
  return createElement(
    Provider,
    {
      values: [
        provide(HoverCardContext, value),
        provide(ButtonContext, mergeTrigger(buttonOuter, triggerProps)),
        provide(ToggleButtonContext, mergeTrigger(toggleOuter, triggerProps)),
        provide(LinkContext, mergeTrigger(linkOuter, triggerProps)),
      ],
    },
    props.children,
  );
}
