import { createContext, createElement, type ReactElement, type ReactNode } from "react";

/** What a selectable item (`Tab`, `ToggleButton`, `Radio`) tells the `SelectionIndicator` inside it. */
export interface SelectionIndicatorValue {
  isSelected: boolean;
  /** The corner-radius class of the control, which the indicator follows. */
  radius?: string | undefined;
}

export const SelectionIndicatorContext = createContext<SelectionIndicatorValue | null>(null);

/**
 * An item's classes plus `isolate`, added after the author's so that no `className` drops it: a
 * `SelectionIndicator` in the item sits at a negative `z-index`, which needs the item to be a
 * stacking context.
 */
export function isolated(className: string | undefined): string {
  return className === undefined ? "isolate" : `${className} isolate`;
}

export function selectionScope(
  isSelected: boolean,
  children: ReactNode,
  radius?: string,
): ReactElement {
  return createElement(
    SelectionIndicatorContext.Provider,
    { value: { isSelected, radius } },
    children,
  );
}
