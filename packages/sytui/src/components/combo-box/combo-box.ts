import { omitUndefined } from "../../runtime/optional.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import {
  createElement,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { useComboBoxState } from "../shared/lazy-stately.ts";
import type { ComboBoxState, Key } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { FieldErrorContext } from "../field-error/field-error.ts";
import { GroupContext, type GroupProps } from "../group/group.ts";
import { FormStateContext, useFormField, type ValidationBehavior } from "../form/form-context.ts";
import {
  useFormValidationState,
  type FormValidationState,
  type ValidationResult,
} from "../form/form-validation.ts";
import { LabelContext } from "../label/label.ts";
import { findListBox } from "../list-box/find-list-box.ts";
import { ListBoxContext, ListStateContext, type ListBoxProps } from "../list-box/list-box.ts";
import { OverlayTriggerStateContext } from "../popover/overlay-trigger-state.ts";
import { PopoverContext, type PopoverProps } from "../popover/popover.ts";
import { TextContext } from "../text/text.ts";
import { InputContext, type InputProps } from "../text-field/input.ts";
import {
  VirtualFocusContext,
  type VirtualFocus,
  createVirtualFocus,
  useCollectionSource,
  useFilter,
  virtualItemId,
} from "../shared/collections/index.ts";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
import { FieldContext, useField } from "../shared/field.ts";
import { useLocale } from "../shared/i18n.ts";
import { requiredString } from "../date-field/required-validation.ts";
import {
  toIntrinsicProps,
  useRenderProps,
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
import { useMergedRefs, useDirtyFlag, useEvent, useHandleRef } from "../shared/utils.ts";
import { ComboBoxStateContext } from "./combo-box-state.ts";

export interface ComboBoxRenderProps extends RenderValues {
  isOpen: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isRequired: boolean;
  /** The input has focus. */
  isFocused: boolean;
}

/** What `validate` receives: the text in the input and the chosen key. */
export interface ComboBoxValue {
  inputValue: string;
  selectedKey: Key | null;
}

/** What opened the popup: focus, typing, or the button / arrow keys. */
export type ComboBoxOpenTrigger = "focus" | "input" | "manual";

export interface ComboBoxProps {
  id?: string;
  /** A `Label`, a `Group` with an `Input` and a `Button`, `Text slot="description"`, `FieldError`, and a `Popover` holding a literal `ListBox`: the options are read from it. */
  children?: ReactNode;
  className?: ClassNameProp<ComboBoxRenderProps>;
  style?: StyleProp<ComboBoxRenderProps>;
  /** The options when they come from outside (controlled): they are shown unfiltered. Default: the `ListBox`'s own. */
  items?: Iterable<unknown>;
  /** The options (uncontrolled): the combo box filters them. */
  defaultItems?: Iterable<unknown>;
  /** The chosen key (controlled); null for none. */
  selectedKey?: Key | null;
  defaultSelectedKey?: Key | null;
  onSelectionChange?: (key: Key | null) => void;
  /** The text in the input (controlled). */
  inputValue?: string;
  defaultInputValue?: string;
  onInputChange?: (value: string) => void;
  /** Called when the popup opens or closes, with what opened it. */
  onOpenChange?: (isOpen: boolean, trigger?: ComboBoxOpenTrigger) => void;
  /** What opens the popup: typing (`"input"`, default), focusing the input (`"focus"`), or only the button and arrow keys (`"manual"`). */
  menuTrigger?: ComboBoxOpenTrigger;
  /** The input may hold text that matches no option; it is committed instead of being reverted. */
  allowsCustomValue?: boolean;
  /** The popup stays open with no matching option (show an empty state). */
  allowsEmptyCollection?: boolean;
  /** Decides which options match the input; default: the text contains the input, ignoring case and accents. */
  defaultFilter?: (textValue: string, inputValue: string) => boolean;
  /** Options that cannot be chosen; defaults to the `ListBox`'s `disabledKeys`. */
  disabledKeys?: Iterable<Key>;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isInvalid?: boolean;
  /** Returns the error message(s) of an invalid value; nothing or `true` when valid. */
  validate?: (value: ComboBoxValue) => ValidationResult;
  validationBehavior?: ValidationBehavior;
  /** The key of the value in `Form`'s submitted data. */
  name?: string;
  /** What `name` submits: the chosen option's key, or the text in the input. Default `"text"` with `allowsCustomValue`, else `"key"`. */
  formValue?: "key" | "text";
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

export const ComboBoxContext = createSlotContext<ComboBoxProps, DirectHandle>();

const COMBO_BOX_CLASS_NAME = FIELD_STACK;

const comboBoxString = defineStrings("comboBox", {
  en: { showSuggestions: "Show suggestions" },
  de: { showSuggestions: "Vorschläge anzeigen" },
  ja: { showSuggestions: "候補を表示" },
  he: { showSuggestions: "הצג הצעות" },
});

interface ComboBoxInputOptions {
  merged: ComboBoxProps;
  state: ComboBoxState<unknown>;
  validation: FormValidationState;
  inputId: string;
  listId: string;
  controlRef: Ref<DirectHandle> | undefined;
  naming: { "aria-label"?: string; "aria-labelledby"?: string; "aria-describedby"?: string };
  virtual: VirtualFocus;
  /** Marks that a change of the text or the choice is waiting for its validation to show. */
  markDirty: () => void;
  /** Reads and clears that mark. */
  takeDirty: () => boolean;
  /** Whether the popup was open when the input lost focus (a press on the button blurs it). */
  openOnBlur: { current: boolean };
}

function useComboBoxInputProps(input: ComboBoxInputOptions): InputProps {
  const { merged, state, validation, virtual, markDirty, takeDirty, openOnBlur } = input;
  const editable = merged.isDisabled !== true && merged.isReadOnly !== true;
  const focusedKey = state.selectionManager.focusedKey;
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!editable) {
      event.continuePropagation();
      return;
    }
    const { key } = event;
    const plain = event.modifiers.length === 0;
    if ((key === "ArrowDown" || key === "ArrowUp") && plain) {
      event.preventDefault();
      if (state.isOpen) virtual.keys.current?.(event);
      else state.open(key === "ArrowDown" ? "first" : "last", "manual");
    } else if ((key === "PageDown" || key === "PageUp") && plain && state.isOpen) {
      virtual.keys.current?.(event);
    } else if (key === "Enter" && plain) {
      // An open popup is choosing: the key must not also submit the form.
      if (state.isOpen) event.preventDefault();
      state.commit();
    } else if (key === "Escape" && plain) {
      // Nothing chosen to revert to and nothing typed: let Escape close what contains the field.
      if (
        state.selectedKey !== null ||
        state.inputValue === "" ||
        merged.allowsCustomValue === true
      ) {
        event.continuePropagation();
      }
      state.revert();
    } else {
      // The caret moves: the focused option no longer follows the text.
      if (key === "Home" || key === "End" || key === "ArrowLeft" || key === "ArrowRight") {
        state.selectionManager.setFocusedKey(null);
      }
      event.continuePropagation();
    }
  };
  return omitUndefined({
    id: input.inputId,
    ref: input.controlRef,
    role: "combobox",
    "aria-expanded": state.isOpen,
    "aria-haspopup": "listbox",
    "aria-autocomplete": "list",
    "aria-controls": state.isOpen ? input.listId : undefined,
    "aria-activedescendant":
      state.isOpen && focusedKey !== null ? virtualItemId(virtual.idPrefix, focusedKey) : undefined,
    ...input.naming,
    value: state.inputValue,
    onChange: (value: string) => {
      markDirty();
      state.setInputValue(value);
    },
    isDisabled: merged.isDisabled === true,
    isReadOnly: merged.isReadOnly === true,
    isRequired: merged.isRequired === true,
    isInvalid: validation.displayValidation.isInvalid,
    ...(merged.autoFocus === undefined ? {} : { autoFocus: merged.autoFocus }),
    onFocus: (event: StateEvent) => {
      openOnBlur.current = false;
      state.setFocused(true);
      merged.onFocus?.(event);
    },
    onBlur: (event: StateEvent) => {
      openOnBlur.current = state.isOpen;
      state.setFocused(false);
      if (takeDirty()) validation.commitValidation();
      merged.onBlur?.(event);
    },
    ...(merged.onFocusChange === undefined ? {} : { onFocusChange: merged.onFocusChange }),
    onKeyDown,
  });
}

function renderValues(
  merged: ComboBoxProps,
  state: ComboBoxState<unknown>,
  validation: FormValidationState,
): ComboBoxRenderProps {
  return {
    isOpen: state.isOpen,
    isDisabled: merged.isDisabled === true,
    isInvalid: validation.displayValidation.isInvalid,
    isRequired: merged.isRequired === true,
    isFocused: state.isFocused,
    ...(state.isOpen ? { state: "open" } : {}),
  };
}

function useComboBoxValidation(
  merged: ComboBoxProps,
  state: ComboBoxState<unknown>,
  takeDirty: () => boolean,
  focus: () => void,
  control: { readonly current: DirectHandle | null },
): FormValidationState {
  const form = useContext(FormStateContext);
  const behavior = merged.validationBehavior ?? form?.validationBehavior ?? "native";
  const { selectedKey, inputValue } = state;
  const asText =
    (merged.formValue ?? (merged.allowsCustomValue === true ? "text" : "key")) === "text";
  const value = asText ? inputValue : selectedKey === null ? "" : String(selectedKey);
  const { validate } = merged;
  const { locale } = useLocale();
  const validation = useFormValidationState({
    isInvalid: merged.isInvalid,
    validate: validate === undefined ? undefined : () => validate({ inputValue, selectedKey }),
    validationBehavior: behavior,
    name: merged.name,
    value,
    ...(behavior === "native" && merged.isRequired === true && value === ""
      ? {
          builtinValidation: {
            isInvalid: true,
            validationErrors: [requiredString(locale, "valueMissing")],
          },
        }
      : {}),
  });
  // A choice is what the user commits: its validation shows once the new value has rendered.
  const commit = useEvent((_choice: Key | null): void => {
    if (takeDirty()) validation.commitValidation();
  });
  useEffect(() => commit(selectedKey), [selectedKey, commit]);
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
      state.setSelectedKey(state.defaultSelectedKey);
      state.setInputValue(state.defaultInputValue);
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

interface ToggleInput {
  state: ComboBoxState<unknown>;
  locale: string;
  inputRef: { current: DirectHandle | null };
  openOnBlur: { current: boolean };
  isUnavailable: boolean;
}

function useToggleButtonProps(input: ToggleInput): ButtonProps {
  const { state, inputRef, openOnBlur } = input;
  return {
    variant: "quiet",
    className: "self-center text-inherit",
    size: "small",
    excludeFromTabOrder: true,
    isDisabled: input.isUnavailable,
    "aria-label": comboBoxString(input.locale, "showSuggestions"),
    "aria-haspopup": "listbox",
    "aria-expanded": state.isOpen,
    onPress: () => {
      // The press moved focus off the input, which closed an open popup: that press closes it.
      const wasOpen = state.isOpen || openOnBlur.current;
      openOnBlur.current = false;
      inputRef.current?.focus();
      if (!wasOpen) state.open(null, "manual");
    },
  };
}

/** The props of the `Popover` and of the `Group` it hangs under; without a group it hangs under the input, which keeps focus. */
function usePopup(
  inputRef: { current: DirectHandle | null },
  group: GroupProps,
): {
  popoverProps: PopoverProps;
  groupProps: GroupProps;
  /** What the popup hangs under: the group's box, or the box of a lone input. */
  anchor: { id: string; attach: Ref<DirectHandle> };
} {
  const groupRef = useHandleRef();
  // The popover anchors to its trigger by id.
  const groupId = useId();
  const anchor = useMemo(
    () => ({
      get current(): DirectHandle | null {
        return groupRef.current ?? inputRef.current;
      },
    }),
    [groupRef, inputRef],
  );
  return {
    groupProps: { ...group, id: groupId, ref: groupRef },
    anchor: { id: groupId, attach: groupRef },
    popoverProps: {
      triggerRef: anchor,
      trigger: "ComboBox",
      placement: "bottom start",
      // The input keeps focus; a press outside moves it, which closes the popup.
      isNonModal: true,
      // The list is at least as wide as the box it hangs under.
      style: ({ defaultStyle }) => {
        const width = anchor.current?.getRect()?.width;
        return width === undefined
          ? { ...defaultStyle }
          : { ...defaultStyle, minWidth: `${width}ch` };
      },
    },
  };
}

/**
 * A labelled text input with a popup list of suggestions: compose `Label`, a `Group` holding an
 * `Input` and a `Button`, `Text slot="description"`, `FieldError` and a `Popover` holding a
 * `ListBox` (a literal element: the combo box builds its items from it, so give it `items`,
 * `children` or both). Typing filters the options (`defaultFilter`); focus stays in the input
 * while ArrowDown and ArrowUp move a virtual focus through the list, published as
 * `aria-activedescendant`. Enter chooses the focused option, Escape reverts the text to the
 * choice. The popup is at most as tall as the room beside the field and the list scrolls inside it.
 * Put the `ListBox` in a `Virtualizer` to window large option sets, and bound its height there
 * (`className="flex flex-col overflow-y-auto max-h-20"`).
 */
export function ComboBox(props: ComboBoxProps): ReactElement {
  const [merged, ref] = useContextProps(props, ComboBoxContext);
  const { locale } = useLocale();
  const listBox = findListBox(merged.children);
  if (listBox === undefined) {
    throw new Error("A ComboBox needs a ListBox among its children (inside its Popover)");
  }
  const source = useCollectionSource<unknown>(listBox.props);
  const { contains } = useFilter();
  const [markDirty, takeDirty] = useDirtyFlag();
  const openOnBlur = useRef(false);
  const state = useComboBoxState<unknown>(
    omitUndefined({
      ...source,
      items: merged.items,
      defaultItems: merged.defaultItems ?? listBox.props.items,
      disabledKeys: merged.disabledKeys ?? listBox.props.disabledKeys,
      selectedKey: merged.selectedKey,
      defaultSelectedKey: merged.defaultSelectedKey,
      onSelectionChange: (key: Key | null) => {
        markDirty();
        merged.onSelectionChange?.(key);
      },
      inputValue: merged.inputValue,
      defaultInputValue: merged.defaultInputValue,
      onInputChange: merged.onInputChange,
      onOpenChange: merged.onOpenChange,
      menuTrigger: merged.menuTrigger,
      allowsCustomValue: merged.allowsCustomValue,
      allowsEmptyCollection: merged.allowsEmptyCollection,
      defaultFilter: merged.defaultFilter ?? contains,
      isDisabled: merged.isDisabled,
      isReadOnly: merged.isReadOnly,
    }),
  );
  const field = useField({ ...merged, ref: undefined });
  const inputRef = useHandleRef();
  const validation = useComboBoxValidation(
    merged,
    state,
    takeDirty,
    field.context.focusControl,
    inputRef,
  );
  const inputId = useId();
  const listId = useId();
  const virtual = useMemo(() => createVirtualFocus(listId), [listId]);
  const { ref: fieldRef, ...naming } = field.fieldProps;
  const controlRef = useMergedRefs<DirectHandle>(inputRef, fieldRef);
  const inputProps = useComboBoxInputProps({
    merged,
    state,
    validation,
    inputId,
    listId,
    controlRef,
    naming,
    virtual,
    markDirty,
    takeDirty,
    openOnBlur,
  });
  const buttonProps = useToggleButtonProps({
    state,
    locale,
    inputRef,
    openOnBlur,
    isUnavailable: merged.isDisabled === true || merged.isReadOnly === true,
  });
  const { popoverProps, groupProps, anchor } = usePopup(inputRef, {
    isDisabled: merged.isDisabled === true,
    isInvalid: validation.displayValidation.isInvalid,
    isReadOnly: merged.isReadOnly === true,
    isRequired: merged.isRequired === true,
  });
  const listBoxProps: ListBoxProps<never> = omitUndefined({
    className: "w-full",
    id: listId,
    autoFocus: state.focusStrategy ?? false,
    escapeKeyBehavior: "none",
    ...(naming["aria-label"] === undefined
      ? { "aria-labelledby": naming["aria-labelledby"] }
      : { "aria-label": naming["aria-label"] }),
  });
  const resolved = useRenderProps({
    ...merged,
    values: renderValues(merged, state, validation),
    defaultClassName: COMBO_BOX_CLASS_NAME,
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
        provide(ComboBoxStateContext, state),
        provide(OverlayTriggerStateContext, state),
        provide(GroupContext, groupProps),
        provide(InputContext, { ...inputProps, anchor }),
        provide(ButtonContext, buttonProps),
        provide(PopoverContext, popoverProps),
        provide(VirtualFocusContext, virtual),
        provide(ListStateContext, state),
        provide(ListBoxContext, listBoxProps),
      ],
      children: createElement("div", toIntrinsicProps({ id: merged.id, ...resolved, ref })),
    }),
  );
}
