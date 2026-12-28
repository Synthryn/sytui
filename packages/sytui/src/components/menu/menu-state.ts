import { createContext } from "react";
import type { RootMenuTriggerState, SubmenuTriggerState } from "react-stately";

/** The open state of the `MenuTrigger` above; submenus open and close through it. */
export const RootMenuTriggerStateContext = createContext<RootMenuTriggerState | null>(null);

/** The submenu a `Menu` is the content of; absent for the root menu. */
export const SubmenuStateContext = createContext<SubmenuTriggerState | null>(null);

/**
 * Inside a submenu: keeps the parent's focus on the item that opened it. A pointer on its way there
 * crosses other items of the parent, and the submenu closes unless one of its own items is reached.
 */
export const SubmenuHoldContext = createContext<(() => void) | null>(null);
