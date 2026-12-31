import type { ToggleState } from "react-stately/useToggleState";
import type { FormValidation } from "../form/form-validation.ts";
import { useValueField } from "../form/use-value-field.ts";
import type { ValidationBehavior } from "../form/form-context.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import {
  Children,
  createContext,
  createElement,
  isValidElement,
  useContext,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { FieldError, FieldErrorContext } from "../field-error/field-error.ts";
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
  focusCue,
  useStateMarker,
  type SelectionGlyphSet,
  type SelectionInteractionProps,
} from "../shared/selection-control.ts";
import { useAscii, useDrawing } from "../../react/root-context.ts";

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
  "inline-flex flex-row items-center gap-1 text-foreground data-[invalid]:text-destructive data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:text-muted-foreground";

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
      // The group resets its own value, once; a box writing its old view of it would undo that.
      if (!grouped) toggle.setSelected(toggle.defaultSelected);
    },
    focus: () => control.handle.current?.focus(),
    element: () => control.handle.current,
  });
}

const isFieldError = (node: ReactNode): boolean =>
  isValidElement(node) && node.type === FieldError;

/** A box on its own takes its `FieldError` out of the label, to stand under the box. */
function splitError(children: CheckboxProps["children"], grouped: boolean) {
  if (grouped || typeof children === "function") return { label: children, errors: [] };
  const all = Children.toArray(children);
  const errors = all.filter(isFieldError);
  if (errors.length === 0) return { label: children, errors };
  const rest = all.filter((node) => !isFieldError(node));
  return { label: rest.length === 1 ? rest[0] : rest, errors };
}

/**
 * A box that is on, off or mixed; Space toggles it, a click toggles it. Inside a `CheckboxGroup` its
 * `value` joins the group's. A box on its own shows its required or server error in a `FieldError`
 * among its children, which stands under the box and is no part of its name.
 */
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
  const { label, errors } = splitError(merged.children, group !== null);
  const root = useSelectionRoot({
    role: "checkbox",
    props: errors.length === 0 ? merged : { ...merged, children: label },
    values,
    defaultClassName: focusCue(CHECKBOX_CLASS_NAME, drawing, glyphSet),
    indicator:
      glyphSet === "ascii"
        ? createElement("span", { key: "indicator", className: tone }, glyph)
        : checkboxMark(values, isIndeterminate, drawing),
    control,
    marker: useStateMarker(merged.isRequired === true, isInvalid),
    state: {
      // The host publishes a boolean `checked`; "mixed" is kept for the React tree and style evidence.
      "aria-checked": isIndeterminate ? "mixed" : isSelected,
      ...(isReadOnly ? { "aria-readonly": true } : {}),
      ...(isRequired ? { "aria-required": true } : {}),
      ...(isInvalid ? { isInvalid: true, "aria-invalid": true } : {}),
    },
  });
  if (errors.length === 0) return root;
  return createElement(
    FieldErrorContext.Provider,
    { value: { isInvalid, validationErrors: validity.validationErrors } },
    createElement("div", { className: "flex flex-col" }, root, ...errors),
  );
}
