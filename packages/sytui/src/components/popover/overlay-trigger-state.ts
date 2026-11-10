import { createContext } from "react";
import type { OverlayTriggerState } from "react-stately";

/** The open state of the overlay trigger above; `DialogTrigger` and `Popover` provide it to their children. */
export const OverlayTriggerStateContext = createContext<OverlayTriggerState | null>(null);

/** Whether a `Dialog` below sits in a modal overlay (the page is inert behind it): it publishes `modal`. */
export const OverlayModalContext = createContext(false);
