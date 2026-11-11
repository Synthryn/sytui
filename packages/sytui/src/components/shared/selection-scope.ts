import { createContext, createElement, type ReactElement, type ReactNode } from "react";

/** What a selectable item (`Tab`, `ToggleButton`, `Radio`) tells the `SelectionIndicator` inside it. */
export interface SelectionIndicatorValue {
  isSelected: boolean;
}

export const SelectionIndicatorContext = createContext<SelectionIndicatorValue | null>(null);

/** `children` of an item, told whether the item is selected. */
export function selectionScope(isSelected: boolean, children: ReactNode): ReactElement {
  return createElement(SelectionIndicatorContext.Provider, { value: { isSelected } }, children);
}
