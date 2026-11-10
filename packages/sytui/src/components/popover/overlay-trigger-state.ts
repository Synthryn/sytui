import { createContext } from "react";
import type { OverlayTriggerState } from "react-stately";

/** The open state of the overlay trigger above; `DialogTrigger` and `Popover` provide it to their children. */
export const OverlayTriggerStateContext = createContext<OverlayTriggerState | null>(null);
