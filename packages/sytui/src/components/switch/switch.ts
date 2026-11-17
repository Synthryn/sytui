import { createElement, type ReactElement, type Ref } from "react";
import { useHitTarget } from "../shared/sizing.ts";
import { switchMark } from "../shared/selection-marks.ts";
import { useToggleState } from "react-stately/useToggleState";
import type { DirectHandle } from "../../react/index.ts";
import {
  SELECTION_GLYPHS,
  useSelectionControl,
  useSelectionRoot,
  type SelectionGlyphSet,
  type SelectionInteractionProps,
} from "../shared/selection-control.ts";
import type { PressEvent } from "../shared/events.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface SwitchRenderProps extends RenderValues {
  isSelected: boolean;
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
}

export interface SwitchProps extends SelectionInteractionProps, RenderProps<SwitchRenderProps> {
  id?: string;
  isSelected?: boolean;
  defaultSelected?: boolean;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  /** Takes focus when it mounts. */
  autoFocus?: boolean;
  /** Keeps it focusable by ref but off the Tab walk. */
  excludeFromTabOrder?: boolean;
  onPress?: (event: PressEvent) => void;
  /** Which default glyphs draw the track. */
  glyphs?: SelectionGlyphSet;
  onChange?: (isSelected: boolean) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const SwitchContext = createSlotContext<SwitchProps, DirectHandle>();

/** Default utilities (theme tokens only). */
const SWITCH_CLASS_NAME =
  "flex flex-row gap-1 text-foreground data-[focus-visible]:underline data-[disabled]:text-muted-foreground";

/** A setting that is on or off and takes effect at once; Space or a click flips it. */
export function Switch(props: SwitchProps): ReactElement {
  const hit = useHitTarget();
  const [merged, ref] = useContextProps(props, props.ref, SwitchContext);
  const isDisabled = merged.isDisabled === true;
  const isReadOnly = merged.isReadOnly === true;
  const toggle = useToggleState({
    isReadOnly,
    ...(merged.isSelected === undefined ? {} : { isSelected: merged.isSelected }),
    ...(merged.defaultSelected === undefined ? {} : { defaultSelected: merged.defaultSelected }),
    ...(merged.onChange === undefined ? {} : { onChange: merged.onChange }),
  });
  const isSelected = toggle.isSelected;
  const control = useSelectionControl({
    props: merged,
    isDisabled,
    onActivate: () => toggle.toggle(),
    ref,
  });
  const values: SwitchRenderProps = {
    isSelected,
    isHovered: control.isHovered,
    isPressed: control.isPressed,
    isFocused: control.isFocused,
    isFocusVisible: control.isFocusVisible,
    isDisabled,
    isReadOnly,
  };
  const glyphs = SELECTION_GLYPHS[merged.glyphs ?? "unicode"];
  const tone = isDisabled
    ? "text-muted-foreground"
    : isSelected
      ? "text-primary"
      : "text-foreground";
  return useSelectionRoot({
    role: "switch",
    props: merged,
    values,
    defaultClassName: `${SWITCH_CLASS_NAME} ${hit.glyph}`,
    indicator:
      merged.glyphs === "ascii"
        ? createElement(
            "span",
            { key: "indicator", className: tone },
            isSelected ? glyphs.switchOn : glyphs.switchOff,
          )
        : switchMark({ isSelected, isDisabled, isInvalid: false }),
    control,
    state: {
      "aria-checked": isSelected,
      ...(isReadOnly ? { "aria-readonly": true } : {}),
    },
  });
}
