import { createContext } from "react";
import type { TooltipTriggerState } from "react-stately";

export const TooltipTriggerStateContext = createContext<TooltipTriggerState | null>(null);
