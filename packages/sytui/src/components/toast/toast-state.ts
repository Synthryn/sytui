import { createContext } from "react";
import type { ToastState } from "react-stately";

export const ToastStateContext = createContext<ToastState<unknown> | null>(null);
