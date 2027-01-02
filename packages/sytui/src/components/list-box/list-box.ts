import { omitUndefined } from "../../runtime/optional.ts";
import {
  createContext,
  createElement,
  memo,
  Fragment,
  useContext,
  useId,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { Key, ListState, Node } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import {
  HeaderContext,
  itemPosition,
  type CollectionSelectionManager,
} from "../shared/collections/index.ts";
import {
  content,
  itemSignature,
  propsOf,
  useListBehavior,
  useListDnd,
  useListCollectionState,
  useListItem,
  useLiveManager,
  usePointedKey,
  type PointedKey,
  useWindowedList,
  type ListBehaviorProps,
  type ListCollectionProps,
} from "../shared/list-collection.ts";
import { dragNodes, type CollectionDnd, type DragAndDropHooks } from "../shared/dnd/index.ts";
import { ButtonContext } from "../button/button.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import {
  createSlotContext,
  DEFAULT_SLOT,
  provide,
  Provider,
  useContextProps,
} from "../shared/slots.ts";
import { emptyRow } from "../shared/row.ts";
import { useCardPadding } from "../shared/spacing.ts";
import { useMergedRefs, useEvent } from "../shared/utils.ts";
import {
  VirtualRows,
  cellHeight,
  useVirtualizerContext,
  type VirtualCollection,
  scrollable,
} from "../shared/virtualizer/index.ts";
import { LIST_BOX_ITEM_CLASS_NAME, type ListBoxItemProps } from "./list-box-item.ts";
import { LIST_BOX_SECTION_CLASS_NAME, type ListBoxSectionProps } from "./list-box-section.ts";
import { VirtualFocusContext } from "../shared/collections/virtual-focus.ts";
import { useRowClassName } from "../shared/lost-fills.ts";
import { createParent } from "../shared/create-parent.ts";

export interface ListBoxRenderProps extends RenderValues {
  /** The collection has no items. */
  isEmpty: boolean;
  /** A drag would drop on the list itself. */
  isDropTarget: boolean;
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
  /** Drag and drop of the items from `useDragAndDrop`. */
  dragAndDropHooks?: DragAndDropHooks;
  /** Hovering an item moves focus to it, so one row is highlighted whether the pointer or the keys moved last. */
  shouldFocusOnHover?: boolean;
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

const LIST_BOX_CLASS_NAME = {
  vertical: "flex flex-col min-w-[20ch] rounded-lg bg-card overflow-hidden",
  horizontal: "flex flex-row gap-1 rounded-lg bg-card",
};

/**
 * Memoised: a keypress changes the signature of the rows whose focus or selection changed, so
 * only those render. `manager` is the live manager, so it never forces a render itself.
 */
const ListBoxOption = memo(function ListBoxOption(props: {
  node: Node<unknown>;
  manager: CollectionSelectionManager;
  /** {@link itemSignature} of the item: what else it reads from `manager`. */
  signature: string;
  isTabStop: boolean;
  onAction: ((key: Key) => void) | undefined;
  focusOnHover: boolean;
  itemRef: Ref<DirectHandle>;
  onFocusedLayout: () => void;
  onPointerFocus: (key: Key) => void;
  dnd: CollectionDnd;
  /** Rows of a windowed item; null in a list that renders every item. */
  height: number | null;
  "aria-posinset"?: number;
  "aria-setsize"?: number;
}): ReactElement {
  const { node, dnd } = props;
  const itemProps = propsOf<ListBoxItemProps>(node);
  const item = useListItem({
    manager: props.manager,
    node,
    props: itemProps,
    isTabStop: props.isTabStop,
    onAction: props.onAction,
    focusOnHover: props.focusOnHover,
    ref: props.itemRef,
    onFocusedLayout: props.onFocusedLayout,
    onPointerFocus: props.onPointerFocus,
    defaultClassName: useRowClassName(LIST_BOX_ITEM_CLASS_NAME),
    dnd: dnd.enabled
      ? {
          hostProps: dnd.itemProps(node.key),
          isDragging: dnd.isDragging(node.key),
          isDropTarget: dnd.isDropOn(node.key),
        }
      : undefined,
  });
  const { children, style, ...resolved } = item.resolved;
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.hostProps,
      "aria-label": itemProps["aria-label"],
      "aria-selected": item.values.isSelected,
      "aria-posinset": props["aria-posinset"],
      "aria-setsize": props["aria-setsize"],
      ...resolved,
      style: props.height === null ? style : { ...style, ...cellHeight(props.height) },
      role: "option",
      ref: item.ref,
    }),
    dnd.enabled
      ? createElement(
          Provider,
          {
            values: [
              provide(ButtonContext, {
                slots: {
                  [DEFAULT_SLOT]: {},
                  drag: {
                    ...dnd.dragButtonProps(node.key),
                    variant: "quiet",
                    className: "self-center",
                    size: "small",
                    excludeFromTabOrder: true,
                  },
                },
              }),
            ],
          },
          content(children),
        )
      : content(children),
  );
});

function ListBoxSectionView(props: {
  node: Node<unknown>;
  /** Rows of a windowed section; null in a list that renders every item. */
  height: number | null;
  children?: ReactNode;
}): ReactElement {
  const { node } = props;
  const headerId = useId();
  const sectionProps = propsOf<ListBoxSectionProps>(node);
  const hasHeader = node.rendered !== undefined && node.rendered !== null;
  const resolved = useRenderProps({
    ...forwardedAttributes(sectionProps),
    className: sectionProps.className,
    style: sectionProps.style,
    values: {},
    defaultClassName: LIST_BOX_SECTION_CLASS_NAME,
  });
  const { children: _children, style, ...rest } = resolved;
  return createElement(
    "div",
    toIntrinsicProps({
      ...rest,
      style: props.height === null ? style : { ...style, ...cellHeight(props.height) },
      "aria-label": sectionProps["aria-label"],
      "aria-labelledby": hasHeader ? headerId : undefined,
      role: "group",
    }),
    createElement(HeaderContext.Provider, { value: { id: headerId } }, node.rendered),
    props.children,
  );
}

/** A row with the places a drag can drop before and after it. */
function betweenDropTargets(dnd: CollectionDnd, key: Key, row: ReactElement): ReactElement {
  return createElement(
    Fragment,
    { key },
    dnd.indicator(key, "before"),
    row,
    dnd.indicator(key, "after"),
  );
}

interface ListBoxViewProps<T> {
  props: ListBoxProps<T>;
  state: ListState<T>;
  forwardedRef: Ref<DirectHandle> | undefined;
}

type ListBoxBodyProps<T> = ListBoxViewProps<T> & {
  virtual?: VirtualCollection<T>;
  pointedKey?: PointedKey;
};

function ListBoxBody<T>(props: ListBoxBodyProps<T>): ReactElement {
  const { props: merged, state, virtual } = props;
  const orientation = merged.orientation ?? "vertical";
  const behavior = useListBehavior(
    state,
    omitUndefined({
      orientation,
      autoFocus: merged.autoFocus,
      shouldFocusWrap: merged.shouldFocusWrap,
      escapeKeyBehavior: merged.escapeKeyBehavior,
      disallowTypeAhead: merged.disallowTypeAhead,
      disallowSelectAll: merged.disallowSelectAll,
      disabledBehavior: merged.disabledBehavior,
      ref: props.forwardedRef,
      itemLayout: virtual?.itemLayout,
      pointedKey: props.pointedKey,
    }),
  );
  const manager = useLiveManager(state.selectionManager);
  const dnd = useListDnd(state, behavior, {
    hooks: merged.dragAndDropHooks,
    orientation,
    label: merged["aria-label"],
    hasAction: merged.onAction !== undefined,
    scrollToKey: virtual?.scrollToKey,
  });
  const onAction = useEvent(merged.onAction);
  // A windowed list takes its end spacing from the layout's `padding`, which its row offsets count.
  const cardPadding = useCardPadding(virtual === undefined && orientation === "vertical");
  const isEmpty = state.collection.size === 0;
  const driver = useContext(VirtualFocusContext);
  const values: ListBoxRenderProps = {
    isEmpty,
    isDropTarget: dnd.target?.type === "root",
    isFocused: state.selectionManager.isFocused,
    isFocusWithin: state.selectionManager.isFocused,
    orientation,
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(merged),
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName: `${LIST_BOX_CLASS_NAME[orientation]}${cardPadding}`,
  });
  const { children: _children, ...rest } = virtual === undefined ? resolved : scrollable(resolved);
  const option = (node: Node<unknown>, height: number | null): ReactElement => {
    const row = createElement(ListBoxOption, {
      ...itemPosition(state.collection, node.key),
      key: node.key,
      node,
      manager,
      signature: `${itemSignature(state.selectionManager, node.key)}|${String(dnd.isDragging(node.key))}${String(dnd.isDropOn(node.key))}`,
      isTabStop: behavior.tabStopKey === node.key,
      onAction: merged.onAction === undefined ? undefined : onAction,
      focusOnHover: merged.shouldFocusOnHover === true,
      itemRef: behavior.itemRef(node.key),
      onFocusedLayout: behavior.onFocusedLayout,
      onPointerFocus: behavior.onPointerFocus,
      height,
      dnd,
    });
    return dnd.enabled ? betweenDropTargets(dnd, node.key, row) : row;
  };
  const nodes: ReactNode[] = [];
  if (virtual !== undefined) {
    nodes.push(
      createElement(VirtualRows<T>, {
        virtual,
        renderItem: (view, children) =>
          view.node.type === "section"
            ? createElement(
                ListBoxSectionView,
                { key: view.key, node: view.node, height: view.height },
                children,
              )
            : option(view.node, view.height),
      }),
    );
  } else {
    for (const node of state.collection) {
      if (node.type !== "section") {
        nodes.push(option(node, null));
        continue;
      }
      const children = [...(state.collection.getChildren?.(node.key) ?? [])];
      nodes.push(
        createParent(
          ListBoxSectionView,
          { key: node.key, node, height: null },
          children.map((child) => option(child, null)),
        ),
      );
    }
  }
  if (isEmpty) nodes.push(...emptyRow(content(merged.renderEmptyState?.(values))));
  return createParent(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-multiselectable": merged.selectionMode === "multiple" ? true : undefined,
      "aria-orientation": orientation === "horizontal" ? "horizontal" : undefined,
      ...rest,
      ...behavior.collectionProps,
      // With no options the list is still a Tab stop, as in a browser; not one driven from a field.
      ...(isEmpty && driver === null ? { tabIndex: 0 } : {}),
      ...(virtual === undefined ? {} : { onLayoutChange: virtual.scrollProps.onLayoutChange }),
      role: "listbox",
      ref: behavior.rootRef,
    }),
    [...nodes, ...dragNodes(dnd)],
  );
}

/** A list below a `Virtualizer`: it scrolls and mounts only the rows near its viewport. */
function WindowedListBox<T>(props: ListBoxViewProps<T>): ReactElement {
  const pointedKey = usePointedKey();
  const virtual = useWindowedList(props.state, undefined, pointedKey);
  const { forwardedRef } = props;
  const { ref } = virtual.scrollProps;
  const merged = useMergedRefs<DirectHandle>(forwardedRef, ref);
  return createElement(ListBoxBody<T>, { ...props, forwardedRef: merged, virtual, pointedKey });
}

function ListBoxView<T>(props: ListBoxViewProps<T>): ReactElement {
  const windowed = useVirtualizerContext() !== null;
  return createElement(windowed ? WindowedListBox<T> : ListBoxBody<T>, props);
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
  const [merged, ref] = useContextProps(props, ListBoxContext);
  const external = useContext(ListStateContext);
  if (external !== null) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the provider's list holds the items of this list
    const state = external as ListState<T>;
    return createElement(ListBoxView<T>, { props: merged, state, forwardedRef: ref });
  }
  return createElement(OwnedListBox<T>, { props: merged, forwardedRef: ref });
}
