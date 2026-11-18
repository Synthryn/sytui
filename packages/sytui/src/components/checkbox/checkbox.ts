import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, useContext, type ReactElement, type Ref } from "react";
import { useHitTarget } from "../shared/sizing.ts";
import { checkboxMark } from "../shared/selection-marks.ts";
import { useToggleState } from "react-stately/useToggleState";
import type { CheckboxGroupState } from "react-stately/useCheckboxGroupState";
import type { DirectHandle } from "../../react/index.ts";
import type { PressEvent } from "../shared/events.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import {
  SELECTION_GLYPHS,
  useSelectionControl,
  useSelectionRoot,
  type SelectionGlyphSet,
  type SelectionInteractionProps,
} from "../shared/selection-control.ts";

export interface CheckboxRenderProps extends RenderValues {
  isSelected: boolean;
  isIndeterminate: boolean;
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
  isInvalid: boolean;
  isRequired: boolean;
}

export interface CheckboxProps extends SelectionInteractionProps, RenderProps<CheckboxRenderProps> {
  id?: string;
  /** The value this checkbox adds to its `CheckboxGroup`; required inside one. */
  value?: string;
  isSelected?: boolean;
  defaultSelected?: boolean;
  /** Shows the mixed state; it does not change by itself, a press still toggles `isSelected`. */
  isIndeterminate?: boolean;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  /** Takes focus when it mounts. */
  autoFocus?: boolean;
  /** Keeps it focusable by ref but off the Tab walk. */
  excludeFromTabOrder?: boolean;
  onPress?: (event: PressEvent) => void;
  /** Which default glyphs draw the box. */
  glyphs?: SelectionGlyphSet;
  onChange?: (isSelected: boolean) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const CheckboxContext = createSlotContext<CheckboxProps, DirectHandle>();

/** The state of the enclosing `CheckboxGroup`, which owns the selection of its checkboxes. */
export const CheckboxGroupStateContext = createContext<CheckboxGroupState | null>(null);

/** Default utilities (theme tokens only). */
const CHECKBOX_CLASS_NAME =
  "flex flex-row gap-1 text-foreground data-[focus-visible]:underline data-[invalid]:text-destructive data-[disabled]:text-muted-foreground";

/** A box that is on, off or mixed; Space toggles it, a click toggles it. Inside a `CheckboxGroup` its `value` joins the group's. */
export function Checkbox(props: CheckboxProps): ReactElement {
  const hit = useHitTarget();
  const [merged, ref] = useContextProps(props, props.ref, CheckboxContext);
  const group = useContext(CheckboxGroupStateContext);
  if (group !== null && merged.value === undefined) {
    throw new Error("A Checkbox inside a CheckboxGroup needs a value");
  }
  const value = merged.value;
  const isDisabled = merged.isDisabled === true || group?.isDisabled === true;
  const isReadOnly = merged.isReadOnly === true || group?.isReadOnly === true;
  const isInvalid = merged.isInvalid === true || group?.isInvalid === true;
  const isRequired = merged.isRequired === true || group?.isRequired === true;
  const toggle = useToggleState(
    omitUndefined({
      isReadOnly,
      isSelected:
        group !== null && value !== undefined ? group.isSelected(value) : merged.isSelected,
      ...(merged.defaultSelected === undefined ? {} : { defaultSelected: merged.defaultSelected }),
      onChange: (selected: boolean) => {
        if (group !== null && value !== undefined) {
          if (selected) group.addValue(value);
          else group.removeValue(value);
        }
        merged.onChange?.(selected);
      },
    }),
  );
  const isSelected = toggle.isSelected;
  const isIndeterminate = merged.isIndeterminate === true;
  const control = useSelectionControl({
    props: merged,
    isDisabled,
    onActivate: () => toggle.toggle(),
    ref,
  });
  const values: CheckboxRenderProps = {
    isSelected,
    isIndeterminate,
    isHovered: control.isHovered,
    isPressed: control.isPressed,
    isFocused: control.isFocused,
    isFocusVisible: control.isFocusVisible,
    isDisabled,
    isReadOnly,
    isInvalid,
    isRequired,
  };
  const glyphs = SELECTION_GLYPHS[merged.glyphs ?? "unicode"];
  const glyph = isIndeterminate
    ? glyphs.checkboxMixed
    : isSelected
      ? glyphs.checkboxOn
      : glyphs.checkboxOff;
  const tone = isDisabled
    ? "text-muted-foreground"
    : isInvalid
      ? "text-destructive"
      : isSelected || isIndeterminate
        ? "text-primary"
        : "text-foreground";
  return useSelectionRoot({
    role: "checkbox",
    props: merged,
    values,
    defaultClassName: `${CHECKBOX_CLASS_NAME} ${hit.glyph}`,
    indicator:
      merged.glyphs === "ascii"
        ? createElement("span", { key: "indicator", className: tone }, glyph)
        : checkboxMark({ isSelected, isDisabled, isInvalid }, isIndeterminate),
    control,
    state: {
      // The host publishes a boolean `checked`; "mixed" is kept for the React tree and style evidence.
      "aria-checked": isIndeterminate ? "mixed" : isSelected,
      ...(isReadOnly ? { "aria-readonly": true } : {}),
      ...(isRequired ? { "aria-required": true } : {}),
      ...(isInvalid ? { isInvalid: true } : {}),
    },
  });
}
