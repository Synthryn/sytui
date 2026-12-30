import type { ToggleState } from "react-stately/useToggleState";
import type { FormValidation } from "../form/form-validation.ts";
import { REQUIRED_MARKER } from "../label/label.ts";
import { useValueField } from "../form/use-value-field.ts";
import type { ValidationBehavior } from "../form/form-context.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import { createContext, createElement, useContext, type ReactElement, type Ref } from "react";
import { checkboxMark } from "../shared/selection-marks.ts";
import { useToggleState } from "../shared/lazy-stately.ts";
import type { CheckboxGroupState } from "react-stately/useCheckboxGroupState";
import type { DirectHandle } from "../../react/index.ts";
import type { PressEvent } from "../shared/events.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import {
  SELECTION_GLYPHS,
  useSelectionControl,
  type SelectionControl,
  useSelectionRoot,
  type SelectionGlyphSet,
  type SelectionInteractionProps,
} from "../shared/selection-control.ts";
import { useAscii, useDrawing } from "../../react/root-context.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";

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
  /** The key of the value in the data of a `Form`; a checkbox in a `CheckboxGroup` leaves it to the group. */
  name?: string;
  validationBehavior?: ValidationBehavior;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const CheckboxContext = createSlotContext<CheckboxProps, DirectHandle>();

/** The state of the enclosing `CheckboxGroup`, which owns the selection of its checkboxes. */
export const CheckboxGroupStateContext = createContext<CheckboxGroupState | null>(null);

const CHECKBOX_CLASS_NAME =
  "inline-flex flex-row items-center gap-1 text-foreground data-[focus-visible]:underline data-[invalid]:text-destructive data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:text-muted-foreground";

/** A box of a group is the group's value; only a box on its own is a field. */
function useCheckboxFormField(input: {
  merged: CheckboxProps;
  toggle: ToggleState;
  group: CheckboxGroupState | null;
  control: SelectionControl;
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
}): FormValidation {
  const { merged, toggle, control } = input;
  const grouped = input.group !== null;
  return useValueField({
    name: grouped ? undefined : merged.name,
    validationBehavior: merged.validationBehavior,
    isDisabled: grouped || input.isDisabled,
    isReadOnly: input.isReadOnly,
    isRequired: !grouped && input.isRequired,
    isInvalid: merged.isInvalid,
    value: !grouped && toggle.isSelected ? (merged.value ?? "on") : undefined,
    reset: () => {
      if (merged.isSelected === undefined) toggle.setSelected(toggle.defaultSelected);
    },
    focus: () => control.handle.current?.focus(),
    element: () => control.handle.current,
  });
}

/** A box that is on, off or mixed; Space toggles it, a click toggles it. Inside a `CheckboxGroup` its `value` joins the group's. */
export function Checkbox(props: CheckboxProps): ReactElement {
  const [merged, ref] = useContextProps(props, CheckboxContext);
  const group = useContext(CheckboxGroupStateContext);
  if (group !== null && merged.value === undefined) {
    throw new Error("A Checkbox inside a CheckboxGroup needs a value");
  }
  const value = merged.value;
  const isDisabled = merged.isDisabled === true || group?.isDisabled === true;
  const isReadOnly = merged.isReadOnly === true || group?.isReadOnly === true;
  const isRequired = merged.isRequired === true || group?.isRequired === true;
  const toggle = useToggleState(
    omitUndefined({
      isReadOnly,
      isSelected:
        group !== null && value !== undefined ? group.isSelected(value) : merged.isSelected,
      defaultSelected: merged.defaultSelected,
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
  const validity = useCheckboxFormField({
    merged,
    toggle,
    group,
    control,
    isDisabled,
    isReadOnly,
    isRequired,
  });
  const isInvalid = merged.isInvalid === true || group?.isInvalid === true || validity.isInvalid;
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
  const drawing = useDrawing();
  const ascii = useAscii();
  const glyphSet = merged.glyphs ?? (ascii ? "ascii" : "unicode");
  const glyphs = SELECTION_GLYPHS[glyphSet];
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
  const { direction } = useLocale();
  return useSelectionRoot({
    role: "checkbox",
    props: merged,
    values,
    defaultClassName: mirrorRow(CHECKBOX_CLASS_NAME, direction),
    indicator:
      glyphSet === "ascii"
        ? createElement("span", { key: "indicator", className: tone }, glyph)
        : checkboxMark(values, isIndeterminate, drawing),
    control,
    marker: merged.isRequired === true ? REQUIRED_MARKER : undefined,
    state: {
      // The host publishes a boolean `checked`; "mixed" is kept for the React tree and style evidence.
      "aria-checked": isIndeterminate ? "mixed" : isSelected,
      ...(isReadOnly ? { "aria-readonly": true } : {}),
      ...(isRequired ? { "aria-required": true } : {}),
      ...(isInvalid ? { isInvalid: true } : {}),
    },
  });
}
