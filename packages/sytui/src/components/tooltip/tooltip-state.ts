import { createContext } from "react";
import type { TooltipTriggerState } from "react-stately";

/** The open state of the tooltip trigger above; `TooltipTrigger` provides it to its `Tooltip`. */
export const TooltipTriggerStateContext = createContext<TooltipTriggerState | null>(null);
