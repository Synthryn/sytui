import { createElement, useContext, type ReactElement } from "react";
import { SelectionIndicatorContext } from "../shared/selection-scope.ts";
import {
  SharedElement,
  type SharedElementProps,
  type SharedElementRenderProps,
} from "../shared-element-transition/index.ts";

export type SelectionIndicatorRenderProps = SharedElementRenderProps;

export interface SelectionIndicatorProps extends Omit<SharedElementProps, "name"> {
  /** Shows the indicator regardless of the item it sits in. Default: whether that item is selected. */
  isSelected?: boolean;
}

/** Default utilities: fills the item behind its content (the item is `relative`); items that paint their own selected background cover it. */
export const SELECTION_INDICATOR_CLASS_NAME = "absolute inset-0 -z-10 bg-primary";

const NAME = "selection-indicator";

/**
 * Marks the selected item of a group and glides to the next one when the selection moves. Put it
 * in a `Tab`, `ToggleButton` or `Radio`; it shows only while that item is selected, and only
 * animates when its group scopes a `SharedElementTransition` (`Tabs`, `ToggleButtonGroup` and
 * `RadioGroup` do).
 */
export function SelectionIndicator(props: SelectionIndicatorProps): ReactElement | null {
  const item = useContext(SelectionIndicatorContext);
  const { isSelected, ...rest } = props;
  if (!(isSelected ?? item?.isSelected ?? false)) return null;
  return createElement(SharedElement, {
    className: SELECTION_INDICATOR_CLASS_NAME,
    ...rest,
    name: NAME,
  });
}
