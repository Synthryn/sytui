import { defineStrings } from "../shared/strings.ts";
import { useLocale } from "../shared/i18n.ts";
import { FIELD_STACK } from "../shared/spacing.ts";
import type { ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext } from "../button/button.ts";
import { GroupContext } from "../group/group.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { useField } from "../shared/field.ts";
import type { RenderProps } from "../shared/props-render.ts";
import { createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { InputContext } from "../text-field/input.ts";
import {
  fieldInputProps,
  useFieldRoot,
  type TextFieldBaseProps,
  type TextFieldRenderProps,
} from "../text-field/text-field.ts";
import { useTextFieldState } from "../text-field/text-field-state.ts";

export type SearchFieldRenderProps = TextFieldRenderProps;

/**
 * `value`, `defaultValue`, `onChange`, `name`, `isDisabled`, `isReadOnly`, `isRequired`,
 * `isInvalid`, `validate`, `validationBehavior`, `autoFocus` and `slot` as for `TextField`, plus:
 */
export interface SearchFieldProps extends TextFieldBaseProps, RenderProps<SearchFieldRenderProps> {
  /** Called with the value when Enter is pressed. */
  onSubmit?: (value: string) => void;
  /** Called when the clear button is pressed, and when Escape cleared a non-empty value. */
  onClear?: () => void;
}

export const SearchFieldContext = createSlotContext<SearchFieldProps, DirectHandle>();

const SEARCH_FIELD_CLASS_NAME = FIELD_STACK;

const searchString = defineStrings("searchField", {
  en: { clear: "Clear search" },
  de: { clear: "Suche löschen" },
  ja: { clear: "検索をクリア" },
  he: { clear: "נקה חיפוש" },
});

/**
 * A text field for queries: Escape clears a non-empty value (an empty one lets Escape travel on),
 * Enter calls `onSubmit`, or without one submits the enclosing `Form`, and a `Button` inside it clears (`ButtonContext` gives it the clear press, `aria-label="Clear search"` and no Tab stop).
 * Put the `Input` and the `Button` in a `Group` to draw them as one box.
 */
export function SearchField(props: SearchFieldProps): ReactElement {
  const { locale } = useLocale();
  const [merged, ref] = useContextProps(props, SearchFieldContext);
  const field = useField({ ...merged, ref: undefined });
  const state = useTextFieldState({
    ...merged,
    focus: field.context.focusControl,
    element: field.context.controlElement,
  });
  const input = fieldInputProps(merged, state, field);
  const editable = merged.isDisabled !== true && merged.isReadOnly !== true;
  const clear = (): void => {
    if (!editable) return;
    state.setValue("");
    merged.onClear?.();
    field.context.focusControl();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    input.onKeyDown?.(event);
    if (event.key === "Escape" && event.modifiers.length === 0) {
      if (state.value === "" || !editable) event.continuePropagation();
      else {
        event.preventDefault();
        clear();
      }
    } else if (event.key === "Enter" && event.modifiers.length === 0 && !event.defaultPrevented) {
      // As on the web: a search field with its own `onSubmit` leaves the form alone.
      if (merged.onSubmit === undefined) state.submitOnEnter(event);
      else {
        event.preventDefault();
        if (!editable) return;
        state.commit();
        merged.onSubmit(state.value);
      }
    }
  };
  return useFieldRoot({
    props: merged,
    ref,
    state,
    field,
    defaultClassName: SEARCH_FIELD_CLASS_NAME,
    contexts: [
      provide(GroupContext, {
        isDisabled: merged.isDisabled === true,
        isInvalid: state.isInvalid,
        isReadOnly: merged.isReadOnly === true,
        isRequired: merged.isRequired === true,
      }),
      provide(InputContext, { ...input, role: "searchbox", onKeyDown }),
      provide(ButtonContext, {
        size: "small",
        // Part of the field, not an action of its form.
        variant: "quiet",
        className: "self-center text-inherit",
        onPress: clear,
        isDisabled: !editable,
        excludeFromTabOrder: true,
        "aria-label": searchString(locale, "clear"),
      }),
    ],
  });
}
