import type { NumberFieldState } from "react-stately/useNumberFieldState";
import type { FormValidation } from "../form/form-validation.ts";
import type { ValidationBehavior } from "../form/form-context.ts";
import { useValueField } from "../form/use-value-field.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import { createElement, useRef, useState, type ReactElement, type Ref } from "react";
import type { DirectHandle, DirectWheelEvent } from "../../react/index.ts";
import { useNumberFieldState } from "../shared/lazy-stately.ts";
import { FieldContext, useField } from "../shared/field.ts";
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
import { useLocale } from "../shared/i18n.ts";
import { useStepperRepeat, type StepperRepeat } from "../shared/stepper-repeat.ts";
import { defineStrings } from "../shared/strings.ts";
import { useEvent } from "../shared/utils.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { GroupContext } from "../group/group.ts";
import { LabelContext } from "../label/label.ts";
import { InputContext, type InputProps } from "../text-field/input.ts";
import { TextContext } from "../text/text.ts";

export interface NumberFieldRenderProps extends RenderValues {
  isFocusWithin: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
}

export interface NumberFieldProps extends RenderProps<NumberFieldRenderProps> {
  id?: string;
  value?: number;
  defaultValue?: number;
  /** Called with the committed number, `NaN` when the field is emptied. */
  onChange?: (value: number) => void;
  minValue?: number;
  maxValue?: number;
  step?: number;
  formatOptions?: Intl.NumberFormatOptions;
  /** The locale that parses and formats the text (`"en-US"`, `"de-DE"`); default is the `I18nProvider` locale. */
  locale?: string;
  /** `"snap"` clamps and rounds to the step on commit; `"validate"` keeps the typed value and reports it invalid. */
  commitBehavior?: "snap" | "validate";
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  /** Returns an error message (or several) for a number that should be invalid. */
  validate?: (value: number) => string | string[] | true | null | undefined;
  autoFocus?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** The key of the value in the data of a `Form`. */
  name?: string;
  validationBehavior?: ValidationBehavior;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const NumberFieldContext = createSlotContext<NumberFieldProps, DirectHandle>();

const NUMBER_FIELD_CLASS_NAME = `${FIELD_STACK} w-full`;

const numberString = defineStrings("numberField", {
  en: { increase: "Increase", decrease: "Decrease" },
  de: { increase: "Erhöhen", decrease: "Verringern" },
  ja: { increase: "増やす", decrease: "減らす" },
  he: { increase: "הגדל", decrease: "הקטן" },
});

/** PageUp and PageDown move ten steps. */
const PAGE_STEPS = 10;

function decimalPlaces(value: number): number {
  const [mantissa = "", exponent = "0"] = value.toExponential().split("e");
  return Math.max(0, mantissa.replace(/^-?\d\.?/u, "").length - Number(exponent));
}

type NumberState = ReturnType<typeof useNumberFieldState>;

/** Arrow, Page, Home and End step the number; Enter commits the text. */
export function handleKey(
  state: NumberState,
  event: KeyboardEvent,
  {
    isReadOnly,
    isDisabled,
    pageStep,
  }: { isReadOnly: boolean; isDisabled: boolean; pageStep: number },
): void {
  const { minValue, maxValue } = state;
  const page = (direction: 1 | -1): void => {
    const current = state.numberValue;
    const base = Number.isNaN(current) ? ((direction > 0 ? minValue : maxValue) ?? 0) : current;
    // The step's own decimal places: `10 * 0.07` already carries binary noise.
    const places = Math.min(Math.max(decimalPlaces(base), decimalPlaces(pageStep)), 100);
    let next = Number((base + direction * PAGE_STEPS * pageStep).toFixed(places));
    if (minValue !== undefined) next = Math.max(next, minValue);
    if (maxValue !== undefined) next = Math.min(next, maxValue);
    state.setNumberValue(next);
  };
  const plain = !event.modifiers.some((modifier) =>
    ["ctrl", "alt", "meta", "super"].includes(modifier),
  );
  const edit = plain && !isReadOnly && !isDisabled;
  const handled = (run: () => void): void => {
    event.preventDefault();
    run();
  };
  if (event.key === "Enter") state.commit();
  else if (edit && event.key === "ArrowUp") handled(() => state.increment());
  else if (edit && event.key === "ArrowDown") handled(() => state.decrement());
  else if (edit && event.key === "PageUp") handled(() => page(1));
  else if (edit && event.key === "PageDown") handled(() => page(-1));
  else if (edit && event.key === "Home" && minValue !== undefined)
    handled(() => state.decrementToMin());
  else if (edit && event.key === "End" && maxValue !== undefined)
    handled(() => state.incrementToMax());
  event.continuePropagation();
}

/** The Stately options a `NumberField` forwards; unset props stay absent. */
function stateOptions(
  merged: NumberFieldProps,
  locale: string,
): Parameters<typeof useNumberFieldState>[0] {
  const { formatOptions, step, validate } = merged;
  return omitUndefined({
    value: merged.value,
    defaultValue: merged.defaultValue,
    onChange: merged.onChange,
    minValue: merged.minValue,
    maxValue: merged.maxValue,
    step,
    formatOptions,
    commitBehavior: merged.commitBehavior,
    validate,
    isDisabled: merged.isDisabled ?? false,
    isReadOnly: merged.isReadOnly ?? false,
    isRequired: merged.isRequired ?? false,
    // A defined `isInvalid` (even false) takes over from `validate`.
    isInvalid: merged.isInvalid,
    locale,
  });
}

/** What PageUp and PageDown move by. */
function pageStepOf(
  step: number | undefined,
  format: Intl.NumberFormatOptions | undefined,
): number {
  return step ?? (format?.style === "percent" ? 0.01 : 1);
}

function stepperProps(
  repeat: StepperRepeat,
  label: string,
  glyph: string,
  isDisabled: boolean,
): ButtonProps {
  return {
    ...repeat,
    variant: "quiet",
    className: "self-center text-inherit",
    size: "small",
    "aria-label": label,
    children: glyph,
    isDisabled,
    excludeFromTabOrder: true,
  };
}

/** Wheel reports closer than this are one stream, as the host counts them. */
const NOTCH_GAP_MS = 32;
/** The most reports one notch sends (Ghostty sends three). */
const NOTCH_REPORTS = 3;

interface Notch {
  readonly at: number;
  readonly direction: number;
  readonly reports: number;
}

/**
 * A focused field steps once for each wheel notch; an unfocused one lets the page scroll, as does a
 * sideways report.
 */
export function useWheelSteps(
  state: { increment: () => void; decrement: () => void },
  steps: boolean,
): { onWheel?: (event: DirectWheelEvent) => void } {
  const notch = useRef<Notch>({ at: 0, direction: 0, reports: 0 });
  const onWheel = useEvent((event: DirectWheelEvent): void => {
    const direction = Math.sign(event.deltaRow);
    if (direction === 0) {
      event.scroll(event.target);
      return;
    }
    const last = notch.current;
    const same =
      direction === last.direction &&
      event.timeStamp - last.at < NOTCH_GAP_MS &&
      last.reports < NOTCH_REPORTS;
    notch.current = { at: event.timeStamp, direction, reports: same ? last.reports + 1 : 1 };
    if (same) return;
    if (direction < 0) state.increment();
    else state.decrement();
  });
  return steps ? { onWheel } : {};
}

function useFocusWithin() {
  const [within, setWithin] = useState(false);
  const onFocusWithin = useEvent(() => setWithin(true));
  const onBlurWithin = useEvent(() => setWithin(false));
  return { within, onFocusWithin, onBlurWithin };
}

/** The number field's entry in an enclosing `Form`: Stately judges the number, the form `isRequired`. */
function useNumberFormField(input: {
  merged: NumberFieldProps;
  state: NumberFieldState;
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  focus: () => void;
  element: () => DirectHandle | null;
}): FormValidation {
  const { merged, state, isDisabled, isReadOnly, isRequired, focus, element } = input;
  return useValueField({
    name: merged.name,
    validationBehavior: merged.validationBehavior,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid: merged.isInvalid,
    value: Number.isNaN(state.numberValue) ? "" : String(state.numberValue),
    verdict: state.realtimeValidation,
    onCommit: () => {
      state.commit();
      state.commitValidation();
    },
    reset: () => {
      state.setNumberValue(state.defaultNumberValue);
      state.resetValidation();
    },
    focus,
    element,
  });
}

/** The two stepper buttons of a field. A press steps and leaves the caret in the text. */
function useSteppers(
  state: NumberFieldState,
  isDisabled: boolean,
  focus: () => void,
  locale: string,
): Readonly<Record<"increment" | "decrement", ButtonProps>> {
  const increaseDisabled = isDisabled || !state.canIncrement;
  const decreaseDisabled = isDisabled || !state.canDecrement;
  const increase = useStepperRepeat({
    step: () => {
      state.increment();
      focus();
    },
    isDisabled: increaseDisabled,
  });
  const decrease = useStepperRepeat({
    step: () => {
      state.decrement();
      focus();
    },
    isDisabled: decreaseDisabled,
  });
  return {
    increment: stepperProps(increase, numberString(locale, "increase"), "+", increaseDisabled),
    decrement: stepperProps(decrease, numberString(locale, "decrease"), "-", decreaseDisabled),
  };
}

/**
 * A text field for a number: `NumberField` > `Group` > `Input` + `Button slot="decrement"` and
 * `Button slot="increment"`, plus `Label`, `Text slot="description"` and `FieldError`. It owns
 * the input text and the stepping; React Stately owns the parsing. The `Input` is a
 * `spinbutton` whose text is Stately's `inputValue`: edits the locale cannot start a number
 * with are refused, the rest stay as typed until blur or Enter.
 */
export function NumberField(props: NumberFieldProps): ReactElement {
  const [merged, ref] = useContextProps(props, NumberFieldContext);
  const { isDisabled = false, isReadOnly = false, isRequired = false } = merged;
  const { formatOptions, step } = merged;
  const inherited = useLocale();
  const locale = merged.locale ?? inherited.locale;
  const state = useNumberFieldState(stateOptions(merged, locale));
  const { labelProps, fieldProps, descriptionProps, errorMessageProps, context } = useField({
    "aria-label": merged["aria-label"],
    "aria-labelledby": merged["aria-labelledby"],
    "aria-describedby": merged["aria-describedby"],
  });
  const validity = useNumberFormField({
    merged,
    state,
    isDisabled,
    isReadOnly,
    isRequired,
    focus: () => context.focusControl(),
    element: () => context.controlElement(),
  });
  const validation = validity.isInvalid ? validity : state.displayValidation;
  const isInvalid = merged.isInvalid === true || validation.isInvalid;
  const { within, onFocusWithin, onBlurWithin } = useFocusWithin();
  const wheel = useWheelSteps(state, within && !isDisabled && !isReadOnly);
  const values: NumberFieldRenderProps = {
    isFocusWithin: within && !isDisabled,
    isDisabled,
    isInvalid,
    isReadOnly,
    isRequired,
  };
  const resolved = useRenderProps({ ...merged, values, defaultClassName: NUMBER_FIELD_CLASS_NAME });
  const onKeyDown = (event: KeyboardEvent): void =>
    handleKey(state, event, { isReadOnly, isDisabled, pageStep: pageStepOf(step, formatOptions) });
  const { ref: inputRef, ...naming } = fieldProps;
  const input: InputProps = omitUndefined({
    ...naming,
    ref: inputRef,
    role: "spinbutton",
    value: state.inputValue,
    onChange: (next: string) => {
      if (!isReadOnly && state.validate(next)) state.setInputValue(next);
    },
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid,
    ...(merged.autoFocus === undefined ? {} : { autoFocus: merged.autoFocus }),
    onKeyDown,
    onBlur: () => state.commit(),
    // Room for the whole value and the caret, even when a className replaces the defaults. A
    // narrower field takes it from the text, which scrolls, and keeps its buttons.
    style: {
      flexGrow: 1,
      flexBasis: "auto",
      width: `${String(Math.max(8, state.inputValue.length + 1))}ch`,
      minWidth: "1ch",
    },
  });

  const steppers = useSteppers(state, isDisabled, () => context.focusControl(), locale);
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
          isInvalid,
          validationErrors: [...validation.validationErrors],
        }),
        provide(GroupContext, { isDisabled, isInvalid, isReadOnly, isRequired }),
        provide(InputContext, input),
        provide(ButtonContext, { slots: { [DEFAULT_SLOT]: {}, ...steppers } }),
      ],
      children: createElement(
        "div",
        toIntrinsicProps({
          ...merged,
          ...resolved,
          onFocusWithin,
          onBlurWithin,
          ...wheel,
          ref,
        }),
      ),
    }),
  );
}
