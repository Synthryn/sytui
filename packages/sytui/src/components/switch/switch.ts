import { useValueField } from "../form/use-value-field.ts";
import { useDrawing, useAsciiOnly } from "../../react/root-context.ts";
import { createElement, type ReactElement, type Ref } from "react";
import { switchMark } from "../shared/selection-marks.ts";
import { useToggleState } from "../shared/lazy-stately.ts";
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
import { mirrorRow, useLocale } from "../shared/i18n.ts";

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
  /** The key of the value in the data of a `Form`. */
  name?: string;
  /** What a `Form` submits while it is on; default `"on"`. */
  value?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const SwitchContext = createSlotContext<SwitchProps, DirectHandle>();

const SWITCH_CLASS_NAME =
  "flex flex-row gap-1 text-foreground data-[focus-visible]:underline data-[disabled]:text-muted-foreground";

export function Switch(props: SwitchProps): ReactElement {
  const [merged, ref] = useContextProps(props, SwitchContext);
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
  useValueField({
    name: merged.name,
    isDisabled,
    isReadOnly,
    isRequired: false,
    value: isSelected ? (merged.value ?? "on") : undefined,
    reset: () => {
      if (merged.isSelected === undefined) toggle.setSelected(toggle.defaultSelected);
    },
    focus: () => control.handle.current?.focus(),
    element: () => control.handle.current,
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
  const drawing = useDrawing();
  const asciiOnly = useAsciiOnly();
  const glyphSet = merged.glyphs ?? (asciiOnly ? "ascii" : "unicode");
  const glyphs = SELECTION_GLYPHS[glyphSet];
  const tone = isDisabled
    ? "text-muted-foreground"
    : isSelected
      ? "text-primary"
      : "text-foreground";
  const { direction } = useLocale();
  return useSelectionRoot({
    role: "switch",
    props: merged,
    values,
    defaultClassName: mirrorRow(SWITCH_CLASS_NAME, direction),
    indicator:
      glyphSet === "ascii"
        ? createElement(
            "span",
            { key: "indicator", className: tone },
            isSelected ? glyphs.switchOn : glyphs.switchOff,
          )
        : switchMark({ ...values, isInvalid: false }, drawing),
    control,
    state: {
      "aria-checked": isSelected,
      ...(isReadOnly ? { "aria-readonly": true } : {}),
    },
  });
}
