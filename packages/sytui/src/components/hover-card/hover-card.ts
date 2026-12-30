import { omitUndefined } from "../../runtime/optional.ts";
import { createElement, useContext, type ReactElement } from "react";
import { usePixelLayout } from "../../react/root-context.ts";
import { cn } from "../../jsx/class-names.ts";
import { LinkContext } from "../link/link.ts";
import { Popover, type PopoverProps } from "../popover/popover.ts";
import { Provider, provide } from "../shared/slots.ts";
import { ToggleButtonContext } from "../toggle-button/toggle-button.ts";
import { HoverCardContext } from "./hover-card-context.ts";

export type HoverCardProps = Pick<
  PopoverProps,
  | "placement"
  | "offset"
  | "crossOffset"
  | "shouldFlip"
  | "containerPadding"
  | "exitDuration"
  | "className"
  | "style"
  | "children"
  | "aria-label"
  | "aria-labelledby"
  | "ref"
>;

const HOVER_CARD_CLASS_NAME = "max-w-[40ch] px-2";

/**
 * The card of a `HoverCardTrigger`: a non-modal popover, so focus stays where it is until Tab
 * moves into it.
 */
export function HoverCard(props: HoverCardProps): ReactElement {
  const trigger = useContext(HoverCardContext);
  if (trigger === null) throw new Error("A HoverCard belongs inside a HoverCardTrigger");
  const { className } = props;
  // With `layout: "pixels"` the popover's border gives the text no room of its own.
  const own = usePixelLayout() ? `${HOVER_CARD_CLASS_NAME} py-2` : HOVER_CARD_CLASS_NAME;
  const popover: PopoverProps = omitUndefined({
    ...props,
    id: trigger.cardId,
    className: typeof className === "function" ? className : cn(own, className),
    triggerRef: trigger.triggerRef,
    trigger: "HoverCardTrigger",
    isOpen: trigger.isOpen,
    onOpenChange: (isOpen: boolean) => {
      if (!isOpen) trigger.dismiss();
    },
    isNonModal: true,
    ...trigger.cardProps,
  });
  // The trigger's own props are for the trigger, not for the links and toggles in its card.
  return createElement(
    Provider,
    { values: [provide(LinkContext, null), provide(ToggleButtonContext, null)] },
    createElement(Popover, popover),
  );
}
