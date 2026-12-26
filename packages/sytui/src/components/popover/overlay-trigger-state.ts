import { createContext } from "react";
import type { OverlayTriggerState } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";

/** The open state of the overlay trigger above; `DialogTrigger` and `Popover` provide it to their children. */
export const OverlayTriggerStateContext = createContext<OverlayTriggerState | null>(null);

/** Whether a `Dialog` below sits in a modal overlay (the page is inert behind it): it publishes `modal`. */
export const OverlayModalContext = createContext(false);

/**
 * Set by a popup that Tab dismisses (a menu, a select's list) instead of keeping Tab inside:
 * `close` ends it, and Tab then moves on from `trigger`.
 */
export const TabDismissContext = createContext<{
  readonly trigger: { readonly current: DirectHandle | null };
  readonly close: () => void;
} | null>(null);
