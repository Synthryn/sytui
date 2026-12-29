import { omitUndefined } from "../../runtime/optional.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import { createElement, useState, type ReactElement, type Ref } from "react";
import type { DirectHandle, DirectWheelEvent } from "../../react/index.ts";
import { getFocused } from "../../direct-focus.ts";
import { useValidationBehavior } from "../date-field/date-field-frame.ts";
import { useRequired } from "../date-field/required-validation.ts";
import { useColorChannelFieldState, useColorFieldState } from "../shared/lazy-stately.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { GroupContext } from "../group/group.ts";
import { LabelContext } from "../label/label.ts";
import { handleKey } from "../number-field/number-field.ts";
import {
  hexOf,
  parseColor,
  spaceOf,
  type Color,
  type ColorChannel,
  type ColorSpace,
  type ColorValue,
} from "../shared/color.ts";
import { COLOR_NAMES } from "../shared/color-names.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { FieldContext, useField } from "../shared/field.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import {
  createSlotContext,
  DEFAULT_SLOT,
  provide,
  Provider,
  useContextProps,
} from "../shared/slots.ts";
import { useEvent } from "../shared/utils.ts";
import { TextContext } from "../text/text.ts";
import { InputContext, type InputProps } from "../text-field/input.ts";

export interface ColorFieldRenderProps extends RenderValues {
  isFocusWithin: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  isEmpty: boolean;
}

export interface ColorFieldProps extends RenderProps<ColorFieldRenderProps> {
  id?: string;
  /** A colour, or `null` for an empty field. */
  value?: ColorValue | null;
  defaultValue?: ColorValue | null;
  /** Called with the committed colour, `null` when the field is emptied. */
  onChange?: (color: Color | null) => void;
  /** Edits one channel as a number; without it the field edits a hex colour (`#ff8800`). */
  channel?: ColorChannel;
  /** The space of `channel`; by default red, green and blue read as RGB, brightness as HSB and the rest as HSL. */
  colorSpace?: ColorSpace;
  /** The locale that parses and formats a channel and names it. */
  locale?: string;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  /** Returns an error message (or several) for a colour that should be invalid. */
  validate?: (color: Color | null) => string | string[] | true | null | undefined;
  autoFocus?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const ColorFieldContext = createSlotContext<ColorFieldProps, DirectHandle>();

const COLOR_FIELD_CLASS_NAME = `${FIELD_STACK} w-full`;

function sharedOptions(merged: ColorFieldProps) {
  return {
    value: merged.value,
    defaultValue: merged.defaultValue,
    onChange: merged.onChange,
    validate: merged.validate,
    isDisabled: merged.isDisabled ?? false,
    isReadOnly: merged.isReadOnly ?? false,
    isRequired: merged.isRequired ?? false,
    // A defined `isInvalid` (even false) takes over from `validate`.
    isInvalid: merged.isInvalid,
  };
}

interface Mode {
  input: InputProps;
  isEmpty: boolean;
  isInvalid: boolean;
  validationErrors: readonly string[];
}

/**
 * A text field for a colour: `ColorField` > `Label` + `Input` + `Text slot="description"` +
 * `FieldError`. By default the `Input` is a hex field (`#ff8800`, partial entries allowed; Arrow and
 * Page keys and the wheel step the colour, Home and End go to black and white); with `channel` it is a `spinbutton` for one channel of the colour.
 */
export function ColorField(props: ColorFieldProps): ReactElement {
  const [merged, ref] = useContextProps(props, ColorFieldContext);
  const inherited = useLocale();
  const locale = merged.locale ?? inherited.locale;
  return merged.channel === undefined
    ? createElement(HexField, { merged, frameRef: ref })
    : createElement(ChannelField, { merged, frameRef: ref, locale, channel: merged.channel });
}

function isNamePrefix(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /^[a-z]+$/u.test(lower) && [...COLOR_NAMES.keys()].some((known) => known.startsWith(lower))
  );
}

function HexField(options: {
  merged: ColorFieldProps;
  frameRef: Ref<DirectHandle> | undefined;
}): ReactElement {
  const { merged, frameRef } = options;
  const { isDisabled = false, isReadOnly = false } = merged;
  const field = useColorFieldState(omitUndefined(sharedOptions(merged)));
  const state = useRequired(field, {
    isRequired: merged.isRequired,
    validationBehavior: useValidationBehavior(undefined),
    isEmpty: field.inputValue === "",
  });
  // As in a browser, only a field whose text was edited judges itself on blur.
  const [edited, setEdited] = useState(false);
  // A colour name is not a hex entry: it is held here until it is whole, then becomes its hex.
  const [name, setName] = useState<string | null>(null);
  const validation = state.displayValidation;
  const commit = (): void => {
    const hex = name === null ? undefined : COLOR_NAMES.get(name.toLowerCase());
    setName(null);
    if (hex !== undefined) state.setColorValue(parseColor(hex));
    // A name that never became whole leaves the colour as it was.
    else if (name !== null)
      state.setInputValue(state.colorValue === null ? "" : hexOf(state.colorValue));
    else state.commit();
    if (edited) state.commitValidation();
    setEdited(false);
  };
  const mode: Mode = {
    isEmpty: state.inputValue === "" && name === null,
    isInvalid: merged.isInvalid === true || validation.isInvalid,
    validationErrors: validation.validationErrors,
    input: {
      role: "textbox",
      value: name ?? state.inputValue,
      onChange: (next) => {
        if (isReadOnly) return;
        setEdited(true);
        if (state.validate(next)) {
          setName(null);
          state.setInputValue(next);
        } else if (isNamePrefix(next)) setName(next);
      },
      onBlur: commit,
      // As React Aria: the wheel steps a focused field, and otherwise scrolls as it would have.
      onWheel: (event: DirectWheelEvent) => {
        if (getFocused() !== event.target || isReadOnly || isDisabled) event.scroll(event.target);
        else if (event.deltaRow > 0) state.increment();
        else if (event.deltaRow < 0) state.decrement();
      },
      onKeyDown: (event: KeyboardEvent) => {
        const plain = !event.modifiers.some((key) =>
          ["ctrl", "alt", "meta", "super"].includes(key),
        );
        const edit = plain && !isReadOnly && !isDisabled;
        const steps: Record<string, () => void> = {
          ArrowUp: () => state.increment(),
          PageUp: () => state.increment(),
          ArrowDown: () => state.decrement(),
          PageDown: () => state.decrement(),
          Home: () => state.decrementToMin(),
          End: () => state.incrementToMax(),
        };
        // Shift with Home or End selects text, as in any input.
        const selects =
          event.modifiers.includes("shift") && (event.key === "Home" || event.key === "End");
        const step =
          edit && !selects && Object.hasOwn(steps, event.key) ? steps[event.key] : undefined;
        if (event.key === "Enter") commit();
        else if (step !== undefined) {
          event.preventDefault();
          step();
        }
        event.continuePropagation();
      },
    },
  };
  return createElement(ColorFieldFrame, { merged, frameRef, mode });
}

function ChannelField(options: {
  merged: ColorFieldProps;
  frameRef: Ref<DirectHandle> | undefined;
  locale: string;
  channel: ColorChannel;
}): ReactElement {
  const { merged, frameRef, locale, channel } = options;
  const { isDisabled = false, isReadOnly = false } = merged;
  const state = useColorChannelFieldState(
    omitUndefined({
      ...sharedOptions(merged),
      channel,
      colorSpace: merged.colorSpace ?? spaceOf(channel),
      locale,
    }),
  );
  const validation = state.displayValidation;
  // The number field's step: a percentage channel counts in hundredths.
  const range = state.colorValue.getChannelRange(channel);
  const percent = state.colorValue.getChannelFormatOptions(channel).style === "percent";
  const pageStep = range.step / (percent && range.maxValue === 100 ? 100 : 1);
  const mode: Mode = {
    isEmpty: state.inputValue === "",
    isInvalid: merged.isInvalid === true || validation.isInvalid,
    validationErrors: validation.validationErrors,
    input: {
      role: "spinbutton",
      value: state.inputValue,
      onChange: (next) => {
        if (!isReadOnly && state.validate(next)) state.setInputValue(next);
      },
      onBlur: () => state.commit(),
      onKeyDown: (event: KeyboardEvent) =>
        handleKey(state, event, { isReadOnly, isDisabled, pageStep }),
      "aria-label": state.colorValue.getChannelName(channel, locale),
    },
  };
  return createElement(ColorFieldFrame, { merged, frameRef, mode });
}

function ColorFieldFrame(options: {
  merged: ColorFieldProps;
  frameRef: Ref<DirectHandle> | undefined;
  mode: Mode;
}): ReactElement {
  const { merged, frameRef, mode } = options;
  const { isDisabled = false, isReadOnly = false, isRequired = false } = merged;
  const { labelProps, fieldProps, descriptionProps, errorMessageProps, context } = useField({
    "aria-label": merged["aria-label"],
    "aria-labelledby": merged["aria-labelledby"],
    "aria-describedby": merged["aria-describedby"],
  });
  const [within, setWithin] = useState(false);
  const onFocusWithin = useEvent(() => setWithin(true));
  const onBlurWithin = useEvent(() => setWithin(false));
  const values: ColorFieldRenderProps = {
    isFocusWithin: within && !isDisabled,
    isDisabled,
    isInvalid: mode.isInvalid,
    isReadOnly,
    isRequired,
    isEmpty: mode.isEmpty,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: COLOR_FIELD_CLASS_NAME,
  });
  const { ref: inputRef, ...naming } = fieldProps;
  // A mode's own name (the channel) is overridden by the field's.
  const input: InputProps = omitUndefined({
    ...mode.input,
    ...naming,
    ref: inputRef,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid: mode.isInvalid,
    ...(merged.autoFocus === undefined ? {} : { autoFocus: merged.autoFocus }),
    style: { flexGrow: 1, minWidth: "8ch" },
  });
  return createElement(
    FieldContext.Provider,
    { value: context },
    createElement(Provider, {
      values: [
        provide(LabelContext, { ...labelProps, isRequired }),
        provide(TextContext, {
          slots: {
            [DEFAULT_SLOT]: {},
            description: descriptionProps,
            errorMessage: errorMessageProps,
          },
        }),
        provide(FieldErrorContext, {
          isInvalid: mode.isInvalid,
          validationErrors: mode.validationErrors,
        }),
        provide(GroupContext, { isDisabled, isInvalid: mode.isInvalid, isReadOnly, isRequired }),
        provide(InputContext, input),
      ],
      children: createElement(
        "div",
        toIntrinsicProps({
          ...merged,
          ...resolved,
          onFocusWithin,
          onBlurWithin,
          ref: frameRef,
        }),
      ),
    }),
  );
}
