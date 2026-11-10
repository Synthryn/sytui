import { createContext } from "react";
import type { ToastState } from "react-stately";

/** The queue state of the `ToastRegion` above, which a `Toast` closes itself through. */
export const ToastStateContext = createContext<ToastState<unknown> | null>(null);
