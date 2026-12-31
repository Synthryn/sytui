import { omitUndefined } from "../../runtime/optional.ts";
import { cn } from "../../jsx/class-names.ts";
import { createElement, useContext, type ReactElement, type Ref } from "react";
import { useToggleState } from "../shared/lazy-stately.ts";
import type { DirectHandle } from "../../react/index.ts";
import {
  CENTRED,
  FILLED_ROW_FOCUS,
  focusRing,
  isFilledRow,
  useControl,
  type ControlSize,
} from "../shared/control.ts";
import { HIT_SLOP } from "../shared/sizing.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePress, type NoClickProps } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { isolated, selectionScope } from "../shared/selection-scope.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useEvent } from "../shared/utils.ts";
import { useBrackets } from "../shared/brackets.ts";
import { LOST_HOVER, useLostFills } from "../shared/lost-fills.ts";
import { ToggleGroupStateContext } from "../toggle-button-group/toggle-button-group.ts";

export interface ToggleButtonRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isSelected: boolean;
}

export interface ToggleButtonProps extends RenderProps<ToggleButtonRenderProps>, NoClickProps {
  /** The key of the button in its `ToggleButtonGroup`; required there. */
  id?: string;
  isSelected?: boolean;
  defaultSelected?: boolean;
  onChange?: (isSelected: boolean) => void;
  isDisabled?: boolean;
  /** `small`, `default`, `large` or `icon`: the same heights as every other control. */
  size?: ControlSize;
  autoFocus?: boolean;
  excludeFromTabOrder?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  onPress?: (event: PressEvent) => void;
  onPressStart?: (event: PressEvent) => void;
  onPressEnd?: (event: PressEvent) => void;
  onPressChange?: (isPressed: boolean) => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  slot?: string | null;
  ref?: Ref<DirectHandle> | undefined;
}

export const ToggleButtonContext = createSlotContext<ToggleButtonProps, DirectHandle>();

const TOGGLE_BUTTON_CLASS_NAME = `${CENTRED} relative w-fit bg-muted text-foreground data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[selected]:data-[hovered]:bg-primary/80 data-[selected]:data-[pressed]:bg-primary data-[selected]:data-[pressed]:text-primary-foreground data-[selected]:data-[pressed]:brightness-75 data-[disabled]:text-muted-foreground data-[selected]:data-[disabled]:bg-primary/40 data-[selected]:data-[disabled]:text-muted-foreground`;

export function ToggleButton(props: ToggleButtonProps): ReactElement {
  const [merged, ref] = useContextProps(props, ToggleButtonContext);
  const group = useContext(ToggleGroupStateContext);
  const own = useToggleState(
    omitUndefined({
      isSelected: merged.isSelected,
      defaultSelected: merged.defaultSelected,
      onChange: merged.onChange,
    }),
  );
  if (group !== null && merged.id === undefined) {
    throw new Error("A ToggleButton inside a ToggleButtonGroup needs an `id`.");
  }
  const isSelected = group === null ? own.isSelected : group.selectedKeys.has(merged.id ?? "");
  const isDisabled = (merged.isDisabled ?? false) || (group?.isDisabled ?? false);
  const radio = group?.selectionMode === "single";
  const toggle = useEvent((): void => {
    if (group === null) own.toggle();
    else group.toggleKey(merged.id ?? "");
  });
  const { hoverProps, isHovered } = useHover(omitUndefined({ ...merged, isDisabled }));
  const { pressProps, isPressed } = usePress({
    ...merged,
    isDisabled,
    onPress: (event) => {
      toggle();
      merged.onPress?.(event);
    },
  });
  const {
    focusableProps,
    ref: focusRef,
    isFocused,
    isFocusVisible,
  } = useFocusable({
    ...merged,
    isDisabled,
    ref,
  });
  const values: ToggleButtonRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isDisabled,
    isSelected,
  };
  const control = useControl(merged.size);
  const filled = isFilledRow(control, isSelected);
  // In 16 colours the muted fill of a button that is off, or disabled, is the page's own colour.
  const lost = useLostFills();
  const bare = lost && (!isSelected || isDisabled);
  const resolved = useRenderProps({
    ...merged,
    values,
    // Merged so that the width of an `icon` box wins over `w-fit`.
    defaultClassName: cn(
      TOGGLE_BUTTON_CLASS_NAME,
      filled ? FILLED_ROW_FOCUS : focusRing(control),
      control.box,
      control.padding,
      lost && !isSelected && LOST_HOVER,
      bare && "rounded-none",
      bare && isSelected && "inverse",
    ),
  });
  const { children, ...rest } = resolved;
  const labelled = useBrackets(
    children,
    typeof merged.className !== "function",
    bare || (isFocusVisible && filled),
  );
  return createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      ...(radio ? { "aria-checked": isSelected } : { "aria-pressed": isSelected }),
      hitSlop: HIT_SLOP,
      ...rest,
      className: isolated(resolved.className),
      children: selectionScope(isSelected, labelled, control.radius),
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      role: radio ? "radio" : "button",
      ref: focusRef,
    }),
  );
}
