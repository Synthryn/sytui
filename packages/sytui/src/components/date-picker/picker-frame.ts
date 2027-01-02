import { useEditedSinceFocus } from "../date-field/edited-since-focus.ts";
import { useRecommitOnEdit } from "../date-field/required-validation.ts";
import { CompactCalendarContext } from "../calendar/calendar-shared.ts";
import * as React from "react";
import { FIELD_STACK } from "../shared/spacing.ts";
import {
  createElement,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import { instanceOfHandle, type DirectHandle } from "../../react/index.ts";
import { focusFirstAtMount } from "../../direct-focus.ts";
import type { OverlayTriggerState } from "react-stately";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { DateInputEditedContext, DateInputPeersContext } from "../date-field/date-field-shared.ts";
import { DialogContext, type DialogProps } from "../dialog/dialog.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { FormStateContext, useFormField, type ValidationBehavior } from "../form/form-context.ts";
import { GroupContext, type GroupProps } from "../group/group.ts";
import { LabelContext } from "../label/label.ts";
import { OverlayTriggerStateContext } from "../popover/overlay-trigger-state.ts";
import { PopoverContext, type PopoverProps } from "../popover/popover.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { FieldContext, useField } from "../shared/field.ts";
import { useFocusManagerRef, type FocusManager } from "../shared/focus-scope.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { DEFAULT_SLOT, provide, Provider, type ProvidedValue } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { useKeyboard, type KeyboardResult } from "../shared/keyboard.ts";
import { useEvent, useHandleRef } from "../shared/utils.ts";
import { TextContext } from "../text/text.ts";

export interface PickerRenderProps extends RenderValues {
  isFocusWithin: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  isInvalid: boolean;
  /** The calendar popover is open (`data-state="open"`). */
  isOpen: boolean;
}

/** The props `DatePicker` and `DateRangePicker` share once their state is built. */
export interface PickerFrameProps extends RenderProps<PickerRenderProps> {
  id?: string | undefined;
  /**
   * `"native"` (the default, or the `Form`'s) holds an out-of-range or unavailable value back until
   * a date is chosen, the user leaves the picker or the form submits, and blocks the submit;
   * `"aria"` shows it live.
   */
  validationBehavior?: ValidationBehavior | undefined;
  /** Focuses the first segment when the picker mounts. */
  autoFocus?: boolean | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "aria-describedby"?: string | undefined;
}

interface Validity {
  readonly isInvalid: boolean;
  readonly validationErrors: readonly string[];
}

/** What the frame reads of `useDatePickerState` and `useDateRangePickerState`. */
interface PickerState extends OverlayTriggerState {
  readonly isInvalid: boolean;
  readonly displayValidation: Validity;
  readonly realtimeValidation: Validity;
  commitValidation(): void;
  resetValidation(): void;
}

/** One value a picker submits to its `Form`: a range submits two. */
interface PickerFormEntry {
  readonly name: string | undefined;
  readonly value: string;
}

export interface PickerFrameInput {
  props: PickerFrameProps;
  frameRef: Ref<DirectHandle> | undefined;
  state: PickerState;
  /** `"DatePicker"` or `"DateRangePicker"`: the `data-trigger` of the popover. */
  kind: string;
  isDisabled: boolean;
  isReadOnly: boolean;
  isRequired: boolean;
  validationBehavior: ValidationBehavior;
  /** The values submitted to a `Form`: the first judges validity, the second is a range's end. */
  entries: readonly [PickerFormEntry, PickerFormEntry];
  /** Restores the default value (a form reset). */
  reset: () => void;
  /** The contexts of the picker's own parts: its state, the field(s) and the calendar. */
  provided: readonly ProvidedValue[];
}

const pickerString = defineStrings("datePicker", {
  en: { calendar: "Calendar" },
  de: { calendar: "Kalender" },
  ja: { calendar: "カレンダー" },
  he: { calendar: "לוח שנה" },
});

const PICKER_CLASS_NAME = FIELD_STACK;

/** A date or time segment: the stops of Left and Right inside a picker. */
const isSegment = (handle: DirectHandle): boolean =>
  instanceOfHandle(handle)?.props.role === "spinbutton";

const VALID: Validity = { isInvalid: false, validationErrors: [] };

/** A focus manager that walks the segments of the group and nothing else (not its button). */
function useSegmentFocus(root: { readonly current: DirectHandle | null }): FocusManager {
  const group = useFocusManagerRef(root);
  return useMemo<FocusManager>(
    () => ({
      focusNext: (options) => group.focusNext({ ...options, accept: isSegment }),
      focusPrevious: (options) => group.focusPrevious({ ...options, accept: isSegment }),
      focusFirst: (options) => group.focusFirst({ ...options, accept: isSegment }),
      focusLast: (options) => group.focusLast({ ...options, accept: isSegment }),
      getFocused: () => group.getFocused(),
    }),
    [group],
  );
}

/** Registers the value(s) of the picker with an enclosing `Form`; a range submits its end under its own name. */
function usePickerForm(
  input: PickerFrameInput,
  segments: FocusManager,
  group: { readonly current: DirectHandle | null },
  forgetEdits: () => void,
): void {
  const { state } = input;
  const form = useContext(FormStateContext);
  const [first, second] = input.entries;
  useFormField(form, {
    name: first.name,
    isDisabled: input.isDisabled,
    isReadOnly: input.isReadOnly,
    validationBehavior: input.validationBehavior,
    value: () => first.value,
    commit: () => {
      // An error already shown stays: a submit did not fix it (a server error clears on an edit).
      if (!state.displayValidation.isInvalid) state.commitValidation();
      return state.realtimeValidation;
    },
    reset: input.reset,
    settle: () => {
      state.resetValidation();
      forgetEdits();
    },
    focus: () => void segments.focusFirst(),
    element: () => group.current,
  });
  // The start judges validity for both values.
  useFormField(form, {
    name: second.name,
    isDisabled: input.isDisabled,
    isReadOnly: input.isReadOnly,
    validationBehavior: input.validationBehavior,
    value: () => second.value,
    commit: () => VALID,
    reset: () => undefined,
    focus: () => void segments.focusFirst(),
    element: () => group.current,
  });
}

/** Alt+ArrowDown and Alt+ArrowUp open the popover from any part of a closed picker. */
function usePickerKeys(state: PickerState, isBlocked: boolean): KeyboardResult {
  const onKeyDown = (event: KeyboardEvent): void => {
    const { key, modifiers } = event;
    const opens =
      !state.isOpen &&
      !isBlocked &&
      modifiers.includes("alt") &&
      (key === "ArrowDown" || key === "ArrowUp");
    if (opens) {
      event.preventDefault();
      state.setOpen(true);
    } else event.continuePropagation();
  };
  return useKeyboard({ onKeyDown });
}

/** Focus within the picker; leaving it for good shows a held-back error. */
function usePickerFocus(input: PickerFrameInput) {
  const { state, entries } = input;
  const [within, setWithin] = useState(false);
  const edits = useEditedSinceFocus(entries.map((entry) => entry.value).join("|"));
  // An unfinished date leaves the values empty, so the inputs report their own edits.
  const typed = useRef(false);
  const onInputEdited = useEvent(() => {
    typed.current = true;
  });
  const onFocusWithin = useEvent(() => {
    setWithin(true);
    edits.enter();
  });
  const onBlurWithin = useEvent(() => {
    setWithin(false);
    // The calendar holds focus while open.
    if (state.isOpen) return;
    const edited = edits.leave() || typed.current;
    typed.current = false;
    // Leaving an unedited value keeps a shown error, such as the server's.
    const filled = entries.some((entry) => entry.value !== "");
    if (edited || (filled && !state.displayValidation.isInvalid)) state.commitValidation();
  });
  // What is now shown is where the next edit starts from.
  const forgetEdits = useEvent(() => {
    typed.current = false;
    edits.forget();
  });
  return { within, onFocusWithin, onBlurWithin, onInputEdited, forgetEdits };
}

/**
 * The element of a date or range picker: a root `view` around its `Label`, `Group` (the inputs and
 * the calendar `Button`), description, `FieldError` and `Popover`. It names and describes the
 * group, wires the button, popover and dialog together, opens the popover on Alt+ArrowDown or
 * Alt+ArrowUp, and registers the value(s) with an enclosing `Form`.
 */
export function PickerFrame(input: PickerFrameInput): ReactElement {
  const { props, frameRef, state, entries, isDisabled, isReadOnly, isRequired, provided } = input;
  const { locale } = useLocale();
  const field = useField({
    "aria-label": props["aria-label"],
    "aria-labelledby": props["aria-labelledby"],
    "aria-describedby": props["aria-describedby"],
  });
  const groupRef = useHandleRef();
  const segments = useSegmentFocus(groupRef);
  const buttonId = useId();
  const groupId = useId();
  const isInvalid = state.displayValidation.isInvalid;
  const { within, onFocusWithin, onBlurWithin, onInputEdited, forgetEdits } = usePickerFocus(input);
  const autoFocus = React.useEffectEvent(() => {
    if (props.autoFocus === true && !isDisabled) focusFirstAtMount(groupRef, { accept: isSegment });
  });
  // Focus on mount only; a later change of the prop does not steal focus.
  useLayoutEffect(() => autoFocus(), []);

  usePickerForm(input, segments, groupRef, forgetEdits);
  useRecommitOnEdit(state, entries.map((entry) => entry.value).join("|"));

  const { fieldProps } = field;
  const labelledby = fieldProps["aria-labelledby"];
  const ariaLabel = fieldProps["aria-label"];
  const calendar = pickerString(locale, "calendar");
  const describedby = fieldProps["aria-describedby"];
  const buttonProps: ButtonProps = {
    id: buttonId,
    size: "small",
    // Part of the field, not the primary action of its form.
    variant: "quiet",
    className: "self-center text-inherit",
    "aria-haspopup": "dialog",
    "aria-expanded": state.isOpen,
    isDisabled: isDisabled || isReadOnly,
    // The button reads "Calendar" plus the picker's name; the dialog it opens reads the same.
    ...(labelledby === undefined
      ? { "aria-label": ariaLabel === undefined ? calendar : `${calendar} ${ariaLabel}` }
      : { "aria-label": calendar, "aria-labelledby": `${buttonId} ${labelledby}` }),
    ...(describedby === undefined ? {} : { "aria-describedby": describedby }),
    onPress: () => state.toggle(),
  };
  const dialogProps: DialogProps =
    labelledby === undefined
      ? { "aria-label": buttonProps["aria-label"] ?? calendar }
      : { "aria-labelledby": `${buttonId} ${labelledby}` };
  const popoverProps: PopoverProps = {
    triggerRef: groupRef,
    trigger: input.kind,
    placement: "bottom start",
  };
  const groupProps: GroupProps = {
    // The popover anchors to the group by its id.
    id: groupId,
    isDisabled,
    isInvalid,
    isReadOnly,
    isRequired,
    ref: groupRef,
    ...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel }),
    ...(labelledby === undefined ? {} : { "aria-labelledby": labelledby }),
    ...(describedby === undefined ? {} : { "aria-describedby": describedby }),
  };

  const { keyboardProps } = usePickerKeys(state, isDisabled || isReadOnly);

  const values: PickerRenderProps = {
    isFocusWithin: within && !isDisabled,
    isDisabled,
    isReadOnly,
    isRequired,
    isInvalid,
    isOpen: state.isOpen,
    ...(state.isOpen ? { state: "open" } : {}),
  };
  const resolved = useRenderProps({ ...props, values, defaultClassName: PICKER_CLASS_NAME });
  return createElement(
    FieldContext.Provider,
    { value: field.context },
    createElement(DateInputPeersContext.Provider, {
      value: segments,
      children: createElement(Provider, {
        values: [
          provide(LabelContext, {
            id: field.labelProps.id,
            isRequired,
            onPointerDown: () => void segments.focusFirst(),
          }),
          provide(TextContext, {
            slots: {
              [DEFAULT_SLOT]: {},
              description: field.descriptionProps,
              errorMessage: field.errorMessageProps,
            },
          }),
          provide(FieldErrorContext, {
            isInvalid,
            validationErrors: state.displayValidation.validationErrors,
          }),
          provide(OverlayTriggerStateContext, state),
          provide(GroupContext, groupProps),
          provide(ButtonContext, buttonProps),
          provide(PopoverContext, popoverProps),
          provide(DialogContext, dialogProps),
          provide(CompactCalendarContext, true),
          provide(DateInputEditedContext, onInputEdited),
          ...provided,
        ],
        children: createElement(
          "div",
          toIntrinsicProps({
            ...(props.id === undefined ? {} : { id: props.id }),
            ...resolved,
            onFocusWithin,
            onBlurWithin,
            ...keyboardProps,
            ref: frameRef,
          }),
        ),
      }),
    }),
  );
}
