import { createContext } from "react";
import type { SelectState } from "react-stately";

/** The state of the `Select` above; `SelectValue` reads the selected item from it. */
export const SelectStateContext = createContext<SelectState<unknown> | null>(null);
