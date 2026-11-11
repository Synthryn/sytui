import { createElement, useContext, type ReactElement, type Ref } from "react";
import type { Node } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { content } from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { SelectStateContext } from "./select-state.ts";

export interface SelectValueRenderProps extends RenderValues {
  /** The selected item's node, or null. */
  selectedItem: Node<unknown> | null;
  /** The text of the selected item (`textValue`). */
  selectedText: string;
}

export interface SelectValueProps extends RenderProps<SelectValueRenderProps> {
  id?: string;
  /** Shown while nothing is selected; `Select`'s `placeholder` supplies it. */
  placeholder?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `SelectValue`: a `Select` provides its `id` (the trigger's name includes it) and placeholder. */
export const SelectValueContext = createSlotContext<SelectValueProps, DirectHandle>();

export const SELECT_VALUE_CLASS_NAME = "flex flex-1 data-[empty]:text-muted-foreground";

/**
 * The selected item of the enclosing `Select`, or its placeholder: put it in the trigger
 * `Button`. It shows the item's own content, or `children` as a function of the selection.
 */
export function SelectValue(props: SelectValueProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, SelectValueContext);
  const state = useContext(SelectStateContext);
  if (state === null) throw new Error("SelectValue needs a Select around it");
  const item = state.selectedItem;
  const values: SelectValueRenderProps = {
    selectedItem: item,
    selectedText: item?.textValue ?? "",
    isEmpty: item === null,
  };
  // An item whose content is a render function shows its text.
  const rendered = typeof item?.rendered === "function" ? item.textValue : item?.rendered;
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: SELECT_VALUE_CLASS_NAME,
    defaultChildren: item === null ? merged.placeholder : rendered,
  });
  const { children, ...rest } = resolved;
  return createElement(
    "view",
    toIntrinsicProps({ id: merged.id, ...rest, ref }),
    content(children),
  );
}
