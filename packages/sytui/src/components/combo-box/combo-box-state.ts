import { createContext } from "react";
import type { ComboBoxState } from "react-stately";

/** The state of the enclosing `ComboBox`: the input value, the open popup and the chosen key. */
export const ComboBoxStateContext = createContext<ComboBoxState<unknown> | null>(null);
