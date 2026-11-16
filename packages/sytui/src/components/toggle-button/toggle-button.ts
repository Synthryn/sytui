import { createElement, useContext, type ReactElement, type Ref } from "react";
import { useToggleState } from "react-stately/useToggleState";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePress } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { selectionScope } from "../shared/selection-scope.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useEvent } from "../shared/utils.ts";
import { useNoColorBrackets } from "../shared/no-color-brackets.ts";
import { ToggleGroupStateContext } from "../toggle-button-group/toggle-button-group.ts";
import { useNoColor } from "../../react/root-context.ts";

export interface ToggleButtonRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isSelected: boolean;
}

export interface ToggleButtonProps extends RenderProps<ToggleButtonRenderProps> {
  /** The key of the button in its `ToggleButtonGroup`; required there. */
  id?: string;
  isSelected?: boolean;
  defaultSelected?: boolean;
  onChange?: (isSelected: boolean) => void;
  isDisabled?: boolean;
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
  ref?: Ref<DirectHandle>;
}

export const ToggleButtonContext = createSlotContext<ToggleButtonProps, DirectHandle>();

/** Default utilities: muted when off, primary when on (`data-[selected]`), never `active:`. */
export const TOGGLE_BUTTON_CLASS_NAME =
  "relative flex w-fit shrink-0 px-2 rounded-lg bg-muted text-foreground data-[hovered]:bg-border data-[pressed]:bg-border data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[selected]:data-[hovered]:bg-primary/80 data-[selected]:data-[pressed]:bg-primary/60 data-[focus-visible]:underline data-[disabled]:text-muted-foreground data-[selected]:data-[disabled]:bg-primary/40 data-[selected]:data-[disabled]:text-foreground";

/** A button with an on/off state, alone (`isSelected`) or keyed by `id` in a `ToggleButtonGroup`. */
export function ToggleButton(props: ToggleButtonProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, ToggleButtonContext);
  const group = useContext(ToggleGroupStateContext);
  const own = useToggleState({
    isSelected: merged.isSelected,
    defaultSelected: merged.defaultSelected,
    onChange: merged.onChange,
  });
  if (group !== null && merged.id === undefined) {
    throw new Error("A ToggleButton inside a ToggleButtonGroup needs an `id`.");
  }
  const isSelected = group === null ? own.isSelected : group.selectedKeys.has(merged.id ?? "");
  const isDisabled = (merged.isDisabled ?? false) || (group?.isDisabled ?? false);
  const toggle = useEvent((): void => {
    if (group === null) own.toggle();
    else group.toggleKey(merged.id ?? "");
  });
  const { hoverProps, isHovered } = useHover({ ...merged, isDisabled });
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
  const noColor = useNoColor();
  const resolved = useRenderProps({
    ...merged,
    values,
    // The native monochrome cue does not reach this node, so the selected inverse is asked for here.
    defaultClassName: noColor
      ? `${TOGGLE_BUTTON_CLASS_NAME} data-[selected]:inverse`
      : TOGGLE_BUTTON_CLASS_NAME,
  });
  const { children, ...rest } = resolved;
  const labelled = useNoColorBrackets(children);
  return createElement(
    "view",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-selected": isSelected,
      ...rest,
      children: selectionScope(isSelected, labelled),
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      role: "button",
      ref: focusRef,
    }),
  );
}
