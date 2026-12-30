import { watchHandlerProps } from "../../handler-errors.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import { createElement, useMemo, useId, useState, type ReactElement, type ReactNode } from "react";
import { usePixelLayout } from "../../react/root-context.ts";
import { useControlledState } from "react-stately/useControlledState";
import { SearchFieldContext } from "../search-field/search-field.ts";
import { TextFieldContext } from "../text-field/text-field.ts";
import { InputContext } from "../text-field/input.ts";
import {
  CollectionFilterContext,
  VirtualFocusContext,
  createVirtualFocus,
  useFilter,
} from "../shared/collections/index.ts";
import { FORM_STACK } from "../shared/spacing.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { Provider, provide } from "../shared/slots.ts";

export interface AutocompleteProps {
  /** A `SearchField` (or `TextField`, or a bare `Input`) and the collection it filters: a `ListBox` or a `Menu`. */
  children?: ReactNode;
  /** The text in the input (controlled). */
  inputValue?: string;
  defaultInputValue?: string;
  onInputChange?: (value: string) => void;
  /** Decides which items match the input; default: the text contains the input, ignoring case and accents. `null` shows every item (the collection filters itself, or loads asynchronously). */
  filter?: ((textValue: string, inputValue: string) => boolean) | null;
  /** Focus the first enabled item on mount and after each change of the input, so Enter runs it (default false: no item is focused until an arrow key). */
  autoFocusFirst?: boolean;
}

/**
 * A text input that filters a collection beside it and drives it with a virtual focus: put a
 * `SearchField` (or `TextField` or `Input`) and a `ListBox` or `Menu` inside. The collection shows
 * the items whose text matches the input; ArrowDown, ArrowUp, PageDown and PageUp move its focus
 * while native focus stays in the input (published as `aria-activedescendant`), and Enter
 * chooses or runs the focused item. Home, End, Left and Right move the caret and drop the
 * collection's focus.
 */
export function Autocomplete(given: AutocompleteProps): ReactElement {
  // With `layout: "pixels"` an input's border is one pixel wide, so the list keeps a space of its own.
  const gap = usePixelLayout() ? "gap-2" : "pixel:gap-0";
  const props = watchHandlerProps(given);
  const [inputValue, setInputValue] = useControlledState(
    props.inputValue,
    props.defaultInputValue ?? "",
    props.onInputChange,
  );
  const { contains } = useFilter();
  const filter = props.filter === undefined ? contains : props.filter;
  const matches = useMemo(
    () => (filter === null ? null : (textValue: string): boolean => filter(textValue, inputValue)),
    [filter, inputValue],
  );
  const id = useId();
  const [activeId, setActiveId] = useState<string | null>(null);
  const virtual = useMemo(
    () => createVirtualFocus(id, setActiveId, props.autoFocusFirst === true),
    [id, props.autoFocusFirst],
  );
  const input = omitUndefined({
    value: inputValue,
    onChange: (value: string): void => {
      virtual.clear.current?.();
      setInputValue(value);
    },
    onBlur: (): void => virtual.clear.current?.(),
    onKeyDown: (event: KeyboardEvent): void => {
      const { key } = event;
      const plain = event.modifiers.length === 0;
      if (
        (key === "ArrowDown" || key === "ArrowUp" || key === "PageDown" || key === "PageUp") &&
        plain
      ) {
        event.preventDefault();
        virtual.keys.current?.(event);
      } else if (key === "Enter" && plain && virtual.press.current !== null) {
        // The key chooses the focused item: it must not also submit the field.
        event.preventDefault();
        virtual.press.current();
      } else if (key === "Home" || key === "End" || key === "ArrowLeft" || key === "ArrowRight") {
        virtual.clear.current?.();
      }
      event.continuePropagation();
    },
    "aria-activedescendant": activeId ?? undefined,
    "aria-autocomplete": "list" as const,
  });
  return createElement(Provider, {
    values: [
      provide(InputContext, input),
      provide(SearchFieldContext, input),
      provide(TextFieldContext, input),
      provide(VirtualFocusContext, virtual),
      provide(CollectionFilterContext, matches),
    ],
    // With pixels a list drawn as a card brings its own row of padding: that is the space under the input.
    children: createElement("div", { className: `${FORM_STACK} ${gap}` }, props.children),
  });
}
