import type { ValidationBehavior } from "../form/form-context.ts";
import { useValueField } from "../form/use-value-field.ts";
import { createElement, useMemo, type ReactElement, type Ref } from "react";
import { omitUndefined } from "../../runtime/optional.ts";
import { useRadioGroupState } from "../shared/lazy-stately.ts";
import type { DirectHandle } from "../../react/index.ts";
import { focusFirst, focusNext, focusPrevious } from "../../direct-focus.ts";
import { useFieldGroup } from "../shared/field-group.ts";
import { SharedElementTransition } from "../shared-element-transition/index.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import { useEvent } from "../shared/utils.ts";
import { RadioGroupStateContext, RadioRovingContext, type RadioRoving } from "./radio.ts";

export interface RadioGroupRenderProps extends RenderValues {
  orientation: "horizontal" | "vertical";
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  isInvalid: boolean;
  isFocusWithin: boolean;
}

export interface RadioGroupProps extends RenderProps<RadioGroupRenderProps> {
  id?: string;
  /** The `value` of the selected radio, or `null` for none. */
  value?: string | null;
  defaultValue?: string | null;
  onChange?: (value: string) => void;
  /** The layout of the radios; both arrow axes move between them whichever it is. */
  orientation?: "horizontal" | "vertical";
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** The key of the value in the data of a `Form`. */
  name?: string;
  validationBehavior?: ValidationBehavior;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const RadioGroupContext = createSlotContext<RadioGroupProps, DirectHandle>();

/** Default utilities per orientation (theme tokens only). */
const RADIO_GROUP_CLASS_NAME = Object.freeze({
  // Centred, so that a lone radio stretched by a taller neighbour stays level with it.
  vertical: `${FIELD_STACK} gap-2 w-fit justify-center`,
  horizontal: "flex flex-row gap-2",
});

/**
 * Owns which `Radio` is selected. One Tab stop: Tab reaches the selected radio (or the first),
 * the arrow keys move focus and selection between radios and wrap. Named by its `Label` or `aria-label`.
 */
export function RadioGroup(props: RadioGroupProps): ReactElement {
  const [merged, ref] = useContextProps(props, RadioGroupContext);
  const orientation = merged.orientation ?? "vertical";
  const isDisabled = merged.isDisabled === true;
  const state = useRadioGroupState(
    omitUndefined({
      isDisabled,
      orientation,
      isReadOnly: merged.isReadOnly,
      isRequired: merged.isRequired,
      isInvalid: merged.isInvalid,
      value: merged.value,
      defaultValue: merged.defaultValue,
      onChange: merged.onChange,
    }),
  );
  const validity = useValueField({
    name: merged.name,
    validationBehavior: merged.validationBehavior,
    isDisabled,
    isReadOnly: state.isReadOnly,
    isRequired: state.isRequired,
    isInvalid: merged.isInvalid,
    value: state.selectedValue ?? undefined,
    reset: () => {
      state.setSelectedValue(state.defaultSelectedValue);
    },
    focus: () => {
      if (group.root.current !== null) focusFirst(group.root.current);
    },
    element: () => group.root.current,
  });
  const isInvalid = state.isInvalid || validity.isInvalid;
  const { validationErrors } = validity;
  const group = useFieldGroup({
    ...merged,
    isDisabled,
    isInvalid,
    validationErrors,
    ref,
    labelInRow: orientation === "horizontal",
  });
  const members = useMemo(() => new WeakMap<DirectHandle, string>(), []);
  const move = useEvent((forward: boolean): DirectHandle | null => {
    const root = group.root.current;
    if (root === null) return null;
    const options = { wrap: true, accept: (handle: DirectHandle) => members.has(handle) };
    return forward ? focusNext(root, options) : focusPrevious(root, options);
  });
  const roving = useMemo<RadioRoving>(
    () => ({ values: members, move: (forward) => move(forward) ?? null }),
    [members, move],
  );
  const values: RadioGroupRenderProps = {
    orientation,
    isDisabled,
    isReadOnly: state.isReadOnly,
    isRequired: state.isRequired,
    isInvalid,
    isFocusWithin: group.isFocusWithin,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: RADIO_GROUP_CLASS_NAME[orientation],
  });
  return createElement(
    SharedElementTransition,
    null,
    createElement(
      Provider,
      {
        values: [
          ...group.provided,
          provide(RadioGroupStateContext, state),
          provide(RadioRovingContext, roving),
        ],
      },
      createElement(
        "div",
        toIntrinsicProps({
          id: merged.id,
          role: "radiogroup",
          "aria-orientation": orientation,
          ...group.hostProps,
          ...resolved,
          ...(isInvalid ? { isInvalid: true, "aria-invalid": true } : {}),
          ...(state.isRequired ? { "aria-required": true } : {}),
          ...(isDisabled ? { isDisabled: true } : {}),
        }),
      ),
    ),
  );
}
