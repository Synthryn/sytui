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

/**
 * Default utilities: fills the item and lies under its content, as on a page. The item is `relative`;
 * `Tab`, `ToggleButton` and `Radio` also isolate themselves, or the negative `z-index` would put the
 * indicator under every opaque ancestor instead, where it cannot be seen.
 */
export const SELECTION_INDICATOR_CLASS_NAME = "absolute inset-0 -z-10 bg-primary";

const NAME = "selection-indicator";

/**
 * Marks the selected item of a group and glides to the next one when the selection moves. Put it
 * first in a `Tab`, `ToggleButton` or `Radio`; it shows only while that item is selected, and only
 * animates when its group scopes a `SharedElementTransition` (`Tabs`, `ToggleButtonGroup` and
 * `RadioGroup` do).
 */
export function SelectionIndicator(props: SelectionIndicatorProps): ReactElement | null {
  const item = useContext(SelectionIndicatorContext);
  const { isSelected, ...rest } = props;
  if (!(isSelected ?? item?.isSelected ?? false)) return null;
  return createElement(SharedElement, {
    className:
      item?.radius === undefined
        ? SELECTION_INDICATOR_CLASS_NAME
        : `${SELECTION_INDICATOR_CLASS_NAME} ${item.radius}`,
    ...rest,
    name: NAME,
  });
}
