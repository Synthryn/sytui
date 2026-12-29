import { createContext, type RefObject } from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { StateEvent } from "../shared/events.ts";

export interface HoverCardTriggerValue {
  readonly isOpen: boolean;
  readonly cardId: string;
  readonly triggerRef: RefObject<DirectHandle | null>;
  /** Closes at once; focus that was in the card goes back to the trigger. */
  readonly dismiss: () => void;
  /** The handlers of the card: it stays open while pointed at or focused. */
  readonly cardProps: {
    readonly onHoverStart: () => void;
    readonly onHoverEnd: () => void;
    readonly onFocusWithin: (event: StateEvent) => void;
    readonly onBlurWithin: () => void;
  };
}

export const HoverCardContext = createContext<HoverCardTriggerValue | null>(null);
