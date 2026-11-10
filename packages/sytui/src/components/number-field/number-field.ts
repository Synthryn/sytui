import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import type { DirectHandle } from "@sytui/react";
import { useNumberFieldState, type NumberFieldState } from "react-stately/useNumberFieldState";
import { FieldContext, useField, type FieldResult } from "../shared/field.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePress } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import {
  createSlotContext,
  provide,
  Provider,
  useContextProps,
  type SlottedContextValue,
} from "../shared/slots.ts";
import { mergeRefs, useEvent } from "../shared/utils.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { GroupContext, type GroupProps } from "../group/group.ts";
import { LabelContext } from "../label/label.ts";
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
  /** The locale that parses and formats the text (`"en-US"`, `"de-DE"`). */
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
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const NumberFieldContext = createSlotContext<NumberFieldProps, DirectHandle>();

export const NUMBER_FIELD_CLASS_NAME = "flex-col w-full";
export const NUMBER_FIELD_INPUT_CLASS_NAME =
  "px-1 text-foreground data-[disabled]:text-muted-foreground data-[invalid]:text-destructive";
export const NUMBER_FIELD_STEPPER_CLASS_NAME =
  "px-1 bg-muted text-foreground data-[hovered]:bg-border data-[pressed]:bg-primary data-[pressed]:text-primary-foreground data-[disabled]:text-muted-foreground";

const DEFAULT_LOCALE = "en-US";
/** PageUp and PageDown move ten steps. */
const PAGE_STEPS = 10;

interface Parts {
  state: NumberFieldState;
  step: number;
  isDisabled: boolean;
  isReadOnly: boolean;
  isInvalid: boolean;
  autoFocus: boolean;
  fieldProps: FieldResult["fieldProps"];
  focusControl: () => void;
}

const PartsContext = createContext<Parts | null>(null);

function useParts(part: string): Parts {
  const parts = useContext(PartsContext);
  if (parts === null) throw new Error(`${part} must be rendered inside a NumberField`);
  return parts;
}

/** Trims binary noise off a decimal sum (`0.1 * 3`). */
function tidy(value: number): number {
  return Number(value.toPrecision(12));
}

/** The text field: it owns the input text, the step buttons and the label; React Stately owns the parsing. */
export function NumberField(props: NumberFieldProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, NumberFieldContext);
  const { isDisabled = false, isReadOnly = false, isRequired = false, autoFocus = false } = merged;
  const { locale = DEFAULT_LOCALE, formatOptions, step, validate } = merged;
  const state = useNumberFieldState({
    ...(merged.value === undefined ? {} : { value: merged.value }),
    ...(merged.defaultValue === undefined ? {} : { defaultValue: merged.defaultValue }),
    ...(merged.onChange === undefined ? {} : { onChange: merged.onChange }),
    ...(merged.minValue === undefined ? {} : { minValue: merged.minValue }),
    ...(merged.maxValue === undefined ? {} : { maxValue: merged.maxValue }),
    ...(step === undefined ? {} : { step }),
    ...(formatOptions === undefined ? {} : { formatOptions }),
    ...(merged.commitBehavior === undefined ? {} : { commitBehavior: merged.commitBehavior }),
    ...(validate === undefined ? {} : { validate }),
    isDisabled,
    isReadOnly,
    isRequired,
    // A defined `isInvalid` (even false) takes over from `validate`.
    ...(merged.isInvalid === undefined ? {} : { isInvalid: merged.isInvalid }),
    locale,
  });
  const validation = state.displayValidation;
  const isInvalid = merged.isInvalid === true || validation.isInvalid;
  const { labelProps, fieldProps, descriptionProps, errorMessageProps, context } = useField({
    "aria-label": merged["aria-label"],
    "aria-labelledby": merged["aria-labelledby"],
    "aria-describedby": merged["aria-describedby"],
  });
  const [within, setWithin] = useState(false);
  const onFocusWithin = useEvent(() => setWithin(true));
  const onBlurWithin = useEvent(() => setWithin(false));
  const values: NumberFieldRenderProps = {
    isFocusWithin: within && !isDisabled,
    isDisabled,
    isInvalid,
    isReadOnly,
    isRequired,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: NUMBER_FIELD_CLASS_NAME,
  });
  const pageStep = step ?? (formatOptions?.style === "percent" ? 0.01 : 1);
  const parts: Parts = {
    state,
    step: pageStep,
    isDisabled,
    isReadOnly,
    isInvalid,
    autoFocus,
    fieldProps,
    focusControl: context.focusControl,
  };
  const groupProps: SlottedContextValue<GroupProps & { ref?: Ref<DirectHandle> | undefined }> = {
    isDisabled,
    isInvalid,
  };
  return createElement(
    FieldContext.Provider,
    { value: context },
    createElement(
      PartsContext.Provider,
      { value: parts },
      createElement(Provider, {
        values: [
          provide(LabelContext, labelProps),
          provide(TextContext, {
            slots: { description: descriptionProps, errorMessage: errorMessageProps },
          }),
          provide(FieldErrorContext, {
            isInvalid,
            validationErrors: validation.validationErrors,
          }),
          provide(GroupContext, groupProps),
        ],
        children: createElement(
          "view",
          toIntrinsicProps({
            ...merged,
            ...resolved,
            onFocusWithin,
            onBlurWithin,
            ref,
          }),
        ),
      }),
    ),
  );
}

export interface NumberFieldInputRenderProps extends RenderValues {
  isHovered: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly: boolean;
}

export interface NumberFieldInputProps extends RenderProps<NumberFieldInputRenderProps> {
  id?: string;
  placeholder?: string;
  ref?: Ref<DirectHandle>;
}

/**
 * The editable text of a number field, a `spinbutton`. The text is Stately's `inputValue`: edits
 * the locale cannot start a number with are refused, the rest stay as typed until blur or Enter.
 */
export function NumberFieldInput(props: NumberFieldInputProps): ReactElement {
  const { state, step, isDisabled, isReadOnly, isInvalid, autoFocus, fieldProps } =
    useParts("NumberFieldInput");
  const { minValue, maxValue } = state;
  const page = (direction: 1 | -1): void => {
    const current = state.numberValue;
    const base = Number.isNaN(current) ? ((direction > 0 ? minValue : maxValue) ?? 0) : current;
    let next = tidy(base + direction * PAGE_STEPS * step);
    if (minValue !== undefined) next = Math.max(next, minValue);
    if (maxValue !== undefined) next = Math.min(next, maxValue);
    state.setNumberValue(next);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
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
  };
  const external = useMemo(
    () => mergeRefs<DirectHandle>(fieldProps.ref, props.ref),
    [fieldProps.ref, props.ref],
  );
  const { focusableProps, ref, isFocused, isFocusVisible } = useFocusable({
    isDisabled,
    autoFocus,
    onKeyDown,
    onBlur: () => state.commit(),
    ref: external,
  });
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const values: NumberFieldInputRenderProps = {
    isHovered,
    isFocused,
    isFocusVisible,
    isDisabled,
    isInvalid,
    isReadOnly,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: NUMBER_FIELD_INPUT_CLASS_NAME,
  });
  const onChange = (next: string): void => {
    if (!isReadOnly && state.validate(next)) state.setInputValue(next);
  };
  return createElement(
    "input",
    toIntrinsicProps(
      {
        ...fieldProps,
        ...props,
        ...resolved,
        // The text needs room even when a className replaces the defaults.
        className: `grow min-w-[32px] ${resolved.className ?? ""}`,
        ...focusableProps,
        ...hoverProps,
        role: "spinbutton",
        value: state.inputValue,
        onChange,
        ref,
      },
      ["value", "placeholder"],
    ),
  );
}

export interface NumberFieldStepperRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isDisabled: boolean;
}

export interface NumberFieldStepperProps extends RenderProps<NumberFieldStepperRenderProps> {
  id?: string;
  isDisabled?: boolean;
  "aria-label"?: string;
  ref?: Ref<DirectHandle>;
}

/** Delay before a held press starts repeating, and the gap between repeats. */
const REPEAT_DELAY_MS = 400;
const REPEAT_INTERVAL_MS = 60;

function Stepper(props: NumberFieldStepperProps, kind: "increment" | "decrement"): ReactElement {
  const {
    state,
    isDisabled: fieldDisabled,
    focusControl,
  } = useParts(kind === "increment" ? "NumberFieldIncrement" : "NumberFieldDecrement");
  const can = kind === "increment" ? state.canIncrement : state.canDecrement;
  const isDisabled = fieldDisabled || props.isDisabled === true || !can;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = (): void => {
    clearTimeout(timer.current ?? undefined);
    timer.current = null;
  };
  const step = useEvent((): void => {
    if (kind === "increment") state.increment();
    else state.decrement();
  });
  const repeat = (delay: number): void => {
    timer.current = setTimeout(() => {
      step();
      repeat(REPEAT_INTERVAL_MS);
    }, delay);
  };
  // A held press ends where the button can no longer step, and with the component.
  useEffect(() => {
    if (isDisabled) stop();
  }, [isDisabled]);
  useEffect(() => stop, []);
  const { pressProps, isPressed } = usePress({
    isDisabled,
    onPressStart: (event) => {
      step();
      // The text keeps the caret: a press never moves focus off it.
      focusControl();
      if (event.pointerType === "mouse") repeat(REPEAT_DELAY_MS);
    },
    onPressEnd: stop,
  });
  const { focusableProps, ref } = useFocusable({
    isDisabled,
    excludeFromTabOrder: true,
    ref: props.ref,
  });
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const values: NumberFieldStepperRenderProps = { isHovered, isPressed, isDisabled };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: NUMBER_FIELD_STEPPER_CLASS_NAME,
    defaultChildren: kind === "increment" ? "+" : "-",
  });
  return createElement(
    "view",
    toIntrinsicProps({
      "aria-label": kind === "increment" ? "Increase" : "Decrease",
      ...props,
      ...resolved,
      ...focusableProps,
      ...hoverProps,
      ...pressProps,
      role: "button",
      ref,
    }),
  );
}

/** Steps the number up; held, it repeats. Disabled at the maximum. */
export function NumberFieldIncrement(props: NumberFieldStepperProps): ReactElement {
  return Stepper(props, "increment");
}

/** Steps the number down; held, it repeats. Disabled at the minimum. */
export function NumberFieldDecrement(props: NumberFieldStepperProps): ReactElement {
  return Stepper(props, "decrement");
}
