import { omitUndefined } from "../../runtime/optional.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import {
  createElement,
  useContext,
  useState,
  useEffect,
  useId,
  useMemo,
  type ReactElement,
  type Ref,
  type RefObject,
} from "react";
import { useSelectState } from "../shared/lazy-stately.ts";
import type { Key, SelectState } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { FormStateContext, useFormField, type ValidationBehavior } from "../form/form-context.ts";
import {
  useFormValidationState,
  type FormValidationState,
  type ValidationResult,
} from "../form/form-validation.ts";
import { LabelContext } from "../label/label.ts";
import { ListBoxContext, ListStateContext, type ListBoxProps } from "../list-box/list-box.ts";
import { findListBox } from "../list-box/find-list-box.ts";
import { OverlayTriggerStateContext, TabDismissContext } from "../popover/overlay-trigger-state.ts";
import { PopoverContext, type PopoverProps } from "../popover/popover.ts";
import { TextContext } from "../text/text.ts";
import {
  ListKeyboardDelegate,
  useCollator,
  useCollectionSource,
  useTypeSelect,
} from "../shared/collections/index.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { FieldContext, useField } from "../shared/field.ts";
import { fieldBox, type FieldSize } from "../shared/field-surface.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type ChildrenProp,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import {
  DEFAULT_SLOT,
  Provider,
  createSlotContext,
  provide,
  useContextProps,
} from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import type { Control } from "../shared/control.ts";
import { cn } from "../../jsx/class-names.ts";
import { useMergedRefs, useDirtyFlag, useEvent, useHandleRef } from "../shared/utils.ts";
import { SelectStateContext } from "./select-state.ts";
import { SelectValueContext, type SelectValueProps } from "./select-value.ts";

export interface SelectRenderProps extends RenderValues {
  isOpen: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isRequired: boolean;
  isFocused: boolean;
}

export interface SelectProps {
  id?: string;
  /**
   * A `Label`, the trigger `Button` holding a `SelectValue`, and the `Popover` with the `ListBox`
   * of the options; or a function of the select's state that returns them.
   */
  children?: ChildrenProp<SelectRenderProps>;
  className?: ClassNameProp<SelectRenderProps>;
  style?: StyleProp<SelectRenderProps>;
  /** The selected key (controlled); null for none. */
  selectedKey?: Key | null;
  defaultSelectedKey?: Key | null;
  onSelectionChange?: (key: Key | null) => void;
  isOpen?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  /** Shown by `SelectValue` while nothing is selected. */
  placeholder?: string;
  /** The height and side padding of the trigger's default styling. */
  size?: FieldSize;
  isDisabled?: boolean;
  /** The choice shows and submits, but cannot be changed: the list does not open. */
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  /** Returns the error message(s) of an invalid selection; nothing or `true` when valid. */
  validate?: (key: Key) => ValidationResult;
  validationBehavior?: ValidationBehavior;
  /** Items that cannot be focused or selected; defaults to the `ListBox`'s `disabledKeys`. */
  disabledKeys?: Iterable<Key>;
  /** The field name of the selected key in `Form`'s submitted data. */
  name?: string;
  autoFocus?: boolean;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Select`. */
export const SelectContext = createSlotContext<SelectProps, DirectHandle>();

const SELECT_CLASS_NAME = FIELD_STACK;

const selectString = defineStrings("select", {
  en: { placeholder: "Select an item", valueMissing: "Please select an item in the list." },
  de: {
    placeholder: "Element auswählen",
    valueMissing: "Bitte wählen Sie ein Element aus der Liste aus.",
  },
  ja: { placeholder: "項目を選択", valueMissing: "リスト内の項目を選択してください。" },
  he: { placeholder: "בחר פריט", valueMissing: "נא לבחור פריט מהרשימה." },
});

interface TriggerInput {
  merged: SelectProps;
  state: SelectState<unknown>;
  triggerId: string;
  valueId: string;
  controlRef: Ref<DirectHandle> | undefined;
  naming: { "aria-label"?: string; "aria-labelledby"?: string; "aria-describedby"?: string };
}

/** The props of the trigger `Button`: open and close keys, typeahead on the closed button, focus and naming. */
function useSelectTrigger(
  input: TriggerInput,
): ButtonProps & { ref?: Ref<DirectHandle> | undefined } {
  const { merged, state, triggerId, valueId, controlRef, naming } = input;
  const { direction } = useLocale();
  const { selectedKey } = state;
  const collator = useCollator();
  const delegate = useMemo(
    () =>
      new ListKeyboardDelegate({
        collection: state.collection,
        disabledKeys: state.disabledKeys,
        collator,
        direction,
      }),
    [state.collection, state.disabledKeys, collator, direction],
  );
  const { typeSelectProps } = useTypeSelect({
    keyboardDelegate: delegate,
    selectionManager: { focusedKey: selectedKey, setFocusedKey: () => undefined },
    // As on the web's closed select: Space opens the list unless an option's name goes on with it.
    unmatchedSpacePresses: true,
    onTypeSelect: (key) => {
      if (merged.isReadOnly !== true) state.setSelectedKey(key);
    },
  });

  // The list mounts with its focus target already chosen, so the popover focuses that item when it is placed.
  const openList = (strategy: "first" | "last" | null, toggle: boolean): void => {
    if (merged.isReadOnly === true) return;
    const key =
      strategy === "last" ? delegate.getLastKey?.() : (selectedKey ?? delegate.getFirstKey?.());
    if (!state.isOpen && key !== undefined) state.selectionManager.setFocusedKey(key);
    if (toggle) state.toggle(strategy);
    else state.open(strategy);
  };
  const labelledby =
    naming["aria-labelledby"] === undefined ? undefined : `${valueId} ${naming["aria-labelledby"]}`;
  const triggerProps: ButtonProps & { ref?: typeof controlRef } = {
    id: triggerId,
    ref: controlRef,
    // A closed select reads as a field, not as the primary action of its form.
    variant: "secondary",
    role: "combobox",
    "aria-haspopup": "listbox",
    "aria-expanded": state.isOpen,
    ...(naming["aria-label"] === undefined ? {} : { "aria-label": naming["aria-label"] }),
    ...(labelledby === undefined ? {} : { "aria-labelledby": labelledby }),
    ...(naming["aria-describedby"] === undefined
      ? {}
      : { "aria-describedby": naming["aria-describedby"] }),
    isDisabled: merged.isDisabled === true,
    ...(merged.isReadOnly === true ? { "data-readonly": "true", "aria-readonly": true } : {}),
    ...(merged.autoFocus === undefined ? {} : { autoFocus: merged.autoFocus }),
    onPress: (event: PressEvent) =>
      openList(event.pointerType === "keyboard" ? "first" : null, true),
    onFocus: (event: StateEvent) => {
      state.setFocused(true);
      merged.onFocus?.(event);
    },
    onBlur: (event: StateEvent) => {
      state.setFocused(false);
      merged.onBlur?.(event);
    },
    ...(merged.onFocusChange === undefined ? {} : { onFocusChange: merged.onFocusChange }),
    onKeyDown: (event: KeyboardEvent) => {
      if (state.isOpen) {
        event.continuePropagation();
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "arrowdown" || key === "arrowup") {
        event.preventDefault();
        openList(key === "arrowdown" ? "first" : "last", false);
      } else if (merged.isReadOnly !== true && (key === "arrowleft" || key === "arrowright")) {
        event.preventDefault();
        stepSelection(state, key === "arrowleft" ? "getKeyBefore" : "getKeyAfter");
      } else if (typeSelectProps.onKeyDown?.(event) !== true) event.continuePropagation();
    },
  };
  return triggerProps;
}

/** Left and Right on the closed trigger choose the option before or after, as in a native select. */
function stepSelection(state: SelectState<unknown>, step: "getKeyBefore" | "getKeyAfter"): void {
  const { collection, selectedKey } = state;
  let key = selectedKey === null ? collection.getFirstKey() : collection[step](selectedKey);
  while (key !== null) {
    if (collection.getItem(key)?.type === "item" && !state.disabledKeys.has(key)) {
      state.setSelectedKey(key);
      return;
    }
    key = collection[step](key);
  }
}

/** Validation of the choice and its registration with the enclosing `Form`. */
function useSelectValidation(
  merged: SelectProps,
  state: SelectState<unknown>,
  takeDirty: () => boolean,
  focus: () => void,
  control: { readonly current: DirectHandle | null },
): FormValidationState {
  const form = useContext(FormStateContext);
  const behavior = merged.validationBehavior ?? form?.validationBehavior ?? "native";
  const { selectedKey } = state;
  const value = selectedKey === null ? "" : String(selectedKey);
  const { validate } = merged;
  const { locale } = useLocale();
  const validation = useFormValidationState({
    isInvalid: merged.isInvalid,
    validate:
      validate === undefined || selectedKey === null ? undefined : () => validate(selectedKey),
    validationBehavior: behavior,
    name: merged.name,
    value,
    ...(behavior === "native" && merged.isRequired === true && value === ""
      ? {
          builtinValidation: {
            isInvalid: true,
            validationErrors: [selectString(locale, "valueMissing")],
          },
        }
      : {}),
  });
  // A choice is what the user commits: its validation shows once the new value has rendered.
  const commit = useEvent((_choice: Key | null): void => {
    if (takeDirty()) validation.commitValidation();
  });
  useEffect(() => commit(selectedKey), [selectedKey, commit]);
  // A reset asks a controlled select for the key it started with; stately keeps none without it.
  const [initialKey] = useState(selectedKey);
  useFormField(form, {
    name: merged.name,
    isDisabled: merged.isDisabled === true,
    isReadOnly: merged.isReadOnly === true,
    validationBehavior: behavior,
    value: () => value,
    commit: () => {
      // An error already shown stays: a submit did not fix it (a server error clears on an edit).
      if (!validation.displayValidation.isInvalid) validation.commitValidation();
      return validation.realtimeValidation;
    },
    reset: () => {
      state.setSelectedKey(merged.defaultSelectedKey ?? initialKey);
      // The reset's own change is no choice of the user's.
      takeDirty();
      validation.resetValidation();
    },
    settle: () => validation.resetValidation(),
    focus,
    element: () => control.current,
  });
  return validation;
}

/**
 * A labelled choice of one option from a popup list: compose `Label`, a `Button` with a
 * `SelectValue`, `Text slot="description"`, `FieldError` and a `Popover` holding a `ListBox`
 * (a literal element, also in what a function child returns: the select builds its items from it).
 * Enter, Space, a press, ArrowDown and ArrowUp open the list; typing on the closed trigger selects the matching option. Focus returns
 * to the trigger when the list closes; the selected key joins `Form`'s data under `name`.
 */
export function Select(props: SelectProps): ReactElement {
  const [merged, ref] = useContextProps(props, SelectContext);
  const { locale } = useLocale();
  const listBox = findListBox(readChildren(merged));
  if (listBox === undefined) {
    throw new Error("A Select needs a ListBox among its children (inside its Popover)");
  }
  const source = useCollectionSource<unknown>(listBox.props);
  const [markDirty, takeDirty] = useDirtyFlag();
  const state = useSelectState<unknown>(
    omitUndefined({
      ...source,
      disabledKeys: merged.disabledKeys ?? listBox.props.disabledKeys,
      selectedKey: merged.selectedKey,
      defaultSelectedKey: merged.defaultSelectedKey,
      onSelectionChange: (key: Key | null) => {
        markDirty();
        merged.onSelectionChange?.(key);
      },
      isOpen: merged.isOpen,
      defaultOpen: merged.defaultOpen,
      onOpenChange: merged.onOpenChange,
      isDisabled: merged.isDisabled,
    }),
  );
  const field = useField({ ...merged, ref: undefined });
  const triggerRef = useHandleRef();
  const validation = useSelectValidation(
    merged,
    state,
    takeDirty,
    field.context.focusControl,
    triggerRef,
  );
  const triggerId = useId();
  const valueId = useId();
  const { ref: fieldRef, ...naming } = field.fieldProps;
  const controlRef = useMergedRefs<DirectHandle>(triggerRef, fieldRef);
  const trigger = useSelectTrigger({ merged, state, triggerId, valueId, controlRef, naming });
  const { isInvalid } = validation.displayValidation;
  const triggerProps: typeof trigger = {
    ...trigger,
    ...(isInvalid ? { "aria-invalid": true } : {}),
    ...(merged.isRequired === true ? { "aria-required": true } : {}),
    // The trigger is a field: the value on the left, whatever follows it (an arrow) at the right edge.
    ...(merged.size === undefined ? {} : { size: merged.size }),
    // The box follows the size in force on the trigger: its own, else the Select's.
    look: triggerLook(isInvalid),
  };
  const valueProps: SelectValueProps = {
    id: valueId,
    placeholder: merged.placeholder ?? selectString(locale, "placeholder"),
  };
  // The list is at least as wide as the trigger.
  const popoverStyle: PopoverProps["style"] = useEvent(({ defaultStyle }) => {
    const width = widthOf(triggerRef);
    return width === undefined ? { ...defaultStyle } : { ...defaultStyle, minWidth: `${width}ch` };
  });
  const popoverProps: PopoverProps = {
    triggerRef,
    trigger: "Select",
    placement: "bottom start",
    style: popoverStyle,
  };
  const listBoxProps: ListBoxProps<never> = {
    // A popup with a minimum width does not stretch its list by itself.
    className: "w-full",
    autoFocus: state.focusStrategy ?? true,
    shouldFocusWrap: true,
    escapeKeyBehavior: "none",
    ...(naming["aria-label"] === undefined
      ? { "aria-labelledby": naming["aria-labelledby"] ?? triggerId }
      : { "aria-label": naming["aria-label"] }),
  };
  // Tab in the open list chooses the focused option and moves on.
  const chooseAndClose = (): void => {
    const { focusedKey, disabledKeys } = state.selectionManager;
    if (focusedKey !== null && !disabledKeys.has(focusedKey)) state.setSelectedKey(focusedKey);
    state.close();
  };
  const values: SelectRenderProps = {
    isOpen: state.isOpen,
    isDisabled: merged.isDisabled === true,
    isInvalid: validation.displayValidation.isInvalid,
    isRequired: merged.isRequired === true,
    isFocused: state.isFocused,
    ...(state.isOpen ? { state: "open" } : {}),
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: SELECT_CLASS_NAME,
  });
  return createElement(
    FieldContext.Provider,
    { value: field.context },
    createElement(Provider, {
      values: [
        provide(LabelContext, { ...field.labelProps, isRequired: merged.isRequired === true }),
        provide(TextContext, {
          slots: {
            [DEFAULT_SLOT]: {},
            description: field.descriptionProps,
            errorMessage: field.errorMessageProps,
          },
        }),
        provide(FieldErrorContext, {
          isInvalid: validation.displayValidation.isInvalid,
          validationErrors: validation.displayValidation.validationErrors,
        }),
        provide(SelectStateContext, state),
        provide(TabDismissContext, { trigger: triggerRef, close: chooseAndClose }),
        provide(OverlayTriggerStateContext, state),
        provide(ButtonContext, triggerProps),
        provide(SelectValueContext, valueProps),
        provide(PopoverContext, popoverProps),
        provide(ListStateContext, state),
        provide(ListBoxContext, listBoxProps),
      ],
      children: createElement("div", toIntrinsicProps({ id: merged.id, ...resolved, ref })),
    }),
  );
}

/**
 * The elements the items are read from. A function child is asked before the items, and so the
 * state, exist: it gets the state the props give.
 */
function readChildren(merged: SelectProps): unknown {
  const { children } = merged;
  if (typeof children !== "function") return children;
  return children({
    isOpen: merged.isOpen ?? merged.defaultOpen ?? false,
    isDisabled: merged.isDisabled === true,
    isInvalid: merged.isInvalid === true,
    isRequired: merged.isRequired === true,
    isFocused: false,
    defaultChildren: undefined,
  });
}

function triggerLook(isInvalid: boolean): (control: Control) => string {
  return (control) =>
    cn(
      `gap-2 min-w-[12ch] ${fieldBox(control, "data-[focus-visible]")}`,
      isInvalid && invalidLook(control),
    );
}

/** Focus keeps the border on a tall cell field and the error moves into the fill; one row has only its fill. */
function invalidLook({ drawing, size }: Control): string {
  if (drawing !== "cells") return "inset-ring-destructive";
  return size === "small"
    ? "bg-destructive text-destructive-foreground data-[focus-visible]:bg-destructive data-[focus-visible]:text-destructive-foreground data-[hovered]:data-[focus-visible]:bg-destructive data-[hovered]:data-[focus-visible]:text-destructive-foreground data-[focus-visible]:underline"
    : "border-destructive data-[focus-visible]:border-ring data-[focus-visible]:bg-destructive/25";
}

function widthOf(handle: RefObject<DirectHandle | null>): number | undefined {
  return handle.current?.getRect()?.width;
}
