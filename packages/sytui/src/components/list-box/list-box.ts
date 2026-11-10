import {
  createContext,
  createElement,
  useContext,
  useId,
  type Context,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { Key, ListState, Node } from "react-stately";
import type { DirectHandle } from "@sytui/react";
import { HeaderContext } from "../shared/collections/index.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import {
  content,
  propsOf,
  useListBehavior,
  useListCollectionState,
  useListItem,
  type ListBehaviorProps,
  type ListCollectionProps,
} from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps, type ContextValue } from "../shared/slots.ts";
import { LIST_BOX_ITEM_CLASS_NAME, type ListBoxItemProps } from "./list-box-item.ts";
import { LIST_BOX_SECTION_CLASS_NAME, type ListBoxSectionProps } from "./list-box-section.ts";

export interface ListBoxRenderProps extends RenderValues {
  /** The collection has no items. */
  isEmpty: boolean;
  /** Focus is on one of the items. */
  isFocused: boolean;
  isFocusWithin: boolean;
  orientation: "horizontal" | "vertical";
}

export interface ListBoxProps<T = object> extends ListCollectionProps<T>, ListBehaviorProps {
  id?: string;
  /** Default `"vertical"`; `"horizontal"` navigates with Left/Right (mirrored in right-to-left locales). */
  orientation?: "horizontal" | "vertical";
  /** Runs with the key of an item that is pressed (or Enter) when it has an action rather than a selection. */
  onAction?: (key: Key) => void;
  /** What to show while there are no items. */
  renderEmptyState?: (values: ListBoxRenderProps) => ReactNode;
  className?: ClassNameProp<ListBoxRenderProps>;
  style?: StyleProp<ListBoxRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `ListBox`: a select or combo box supplies the props of its list. */
export const ListBoxContext = createSlotContext<ListBoxProps<never>, DirectHandle>();

/** The list state a `ListBox` renders instead of building its own (a select owns the state of its list). */
export const ListStateContext = createContext<ListState<unknown> | null>(null);

export const LIST_BOX_CLASS_NAME = { vertical: "flex flex-col", horizontal: "flex flex-row gap-1" };

function ListBoxOption(props: {
  node: Node<unknown>;
  state: ListState<unknown>;
  tabStopKey: Key | null;
  onAction: ((key: Key) => void) | undefined;
  itemRef: Ref<DirectHandle>;
}): ReactElement {
  const { node, state } = props;
  const itemProps = propsOf<ListBoxItemProps>(node);
  const item = useListItem({
    manager: state.selectionManager,
    node,
    props: itemProps,
    isTabStop: props.tabStopKey === node.key,
    onAction: props.onAction,
    ref: props.itemRef,
    defaultClassName: LIST_BOX_ITEM_CLASS_NAME,
  });
  const { children, ...resolved } = item.resolved;
  return createElement(
    "view",
    toIntrinsicProps({
      ...item.hostProps,
      "aria-label": itemProps["aria-label"],
      "aria-selected": item.values.isSelected,
      ...resolved,
      role: "option",
      ref: item.ref,
    }),
    content(children),
  );
}

function ListBoxSectionView(props: { node: Node<unknown>; children?: ReactNode }): ReactElement {
  const { node } = props;
  const headerId = useId();
  const sectionProps = propsOf<ListBoxSectionProps>(node);
  const hasHeader = node.rendered !== undefined && node.rendered !== null;
  const resolved = useRenderProps({
    className: sectionProps.className,
    style: sectionProps.style,
    values: {},
    defaultClassName: LIST_BOX_SECTION_CLASS_NAME,
  });
  const { children: _children, ...rest } = resolved;
  return createElement(
    "view",
    toIntrinsicProps({
      ...rest,
      "aria-label": sectionProps["aria-label"],
      "aria-labelledby": hasHeader ? headerId : undefined,
      role: "group",
    }),
    createElement(HeaderContext.Provider, { value: { id: headerId } }, node.rendered),
    props.children,
  );
}

function ListBoxView<T>(props: {
  props: ListBoxProps<T>;
  state: ListState<T>;
  forwardedRef: Ref<DirectHandle> | undefined;
}): ReactElement {
  const { props: merged, state } = props;
  const { direction } = useLocale();
  const orientation = merged.orientation ?? "vertical";
  const behavior = useListBehavior(state, {
    orientation,
    autoFocus: merged.autoFocus,
    shouldFocusWrap: merged.shouldFocusWrap,
    escapeKeyBehavior: merged.escapeKeyBehavior,
    disallowTypeAhead: merged.disallowTypeAhead,
    disallowSelectAll: merged.disallowSelectAll,
    disabledBehavior: merged.disabledBehavior,
    ref: props.forwardedRef,
  });
  const isEmpty = state.collection.size === 0;
  const values: ListBoxRenderProps = {
    isEmpty,
    isFocused: state.selectionManager.isFocused,
    isFocusWithin: state.selectionManager.isFocused,
    orientation,
  };
  const resolved = useRenderProps({
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName: mirrorRow(LIST_BOX_CLASS_NAME[orientation], direction),
  });
  const { children: _children, ...rest } = resolved;
  const option = (node: Node<unknown>): ReactElement =>
    createElement(ListBoxOption, {
      key: node.key,
      node,
      state,
      tabStopKey: behavior.tabStopKey,
      onAction: merged.onAction,
      itemRef: behavior.itemRef(node.key),
    });
  const nodes: ReactElement[] = [];
  for (const node of state.collection) {
    if (node.type !== "section") {
      nodes.push(option(node));
      continue;
    }
    const children = [...(state.collection.getChildren?.(node.key) ?? [])];
    nodes.push(createElement(ListBoxSectionView, { key: node.key, node }, ...children.map(option)));
  }
  if (isEmpty && merged.renderEmptyState !== undefined) {
    nodes.push(createElement("view", { key: "empty" }, content(merged.renderEmptyState(values))));
  }
  return createElement(
    "view",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-multiselectable": merged.selectionMode === "multiple" ? true : undefined,
      "aria-orientation": orientation === "horizontal" ? "horizontal" : undefined,
      ...rest,
      ...behavior.collectionProps,
      role: "listbox",
      ref: behavior.rootRef,
    }),
    ...nodes,
  );
}

function OwnedListBox<T>(props: {
  props: ListBoxProps<T>;
  forwardedRef: Ref<DirectHandle> | undefined;
}): ReactElement {
  const state = useListCollectionState<T>(props.props);
  return createElement(ListBoxView<T>, {
    props: props.props,
    state,
    forwardedRef: props.forwardedRef,
  });
}

/**
 * A list of options to choose from: static `ListBoxItem`s and `ListBoxSection`s, or `items` with a
 * function child. Tab reaches one item; arrows, Home, End, PageUp, PageDown and typing move
 * focus; Space or a press selects per `selectionMode` and `selectionBehavior`.
 */
export function ListBox<T = object>(props: ListBoxProps<T>): ReactElement {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the context carries the props of a list of any item type
  const context = ListBoxContext as unknown as Context<ContextValue<ListBoxProps<T>, DirectHandle>>;
  const [merged, ref] = useContextProps(props, props.ref, context);
  const external = useContext(ListStateContext);
  if (external !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the provider's list holds the items of this list
    const state = external as unknown as ListState<T>;
    return createElement(ListBoxView<T>, { props: merged, state, forwardedRef: ref });
  }
  return createElement(OwnedListBox<T>, { props: merged, forwardedRef: ref });
}
