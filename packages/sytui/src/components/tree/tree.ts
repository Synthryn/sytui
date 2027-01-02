import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  Fragment,
  isValidElement,
  memo,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { useTreeState } from "../shared/lazy-stately.ts";
import type { Key, Node, TreeState } from "react-stately";
import { instanceOfHandle, type DirectHandle } from "../../react/index.ts";
import type { DirectKeyEvent } from "../../direct-event-types.ts";
import { focusNext, focusPrevious, getFocused } from "../../direct-focus.ts";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import {
  useCollectionSource,
  type CollectionSelectionManager,
} from "../shared/collections/index.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  content,
  isWithin,
  itemSignature,
  propsOf,
  useListBehavior,
  useListDnd,
  useListItem,
  useLiveManager,
  useWindowedList,
  type ListBehavior,
  type ListBehaviorProps,
  type ListCollectionProps,
} from "../shared/list-collection.ts";
import { dragNodes, type CollectionDnd, type DragAndDropHooks } from "../shared/dnd/index.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import {
  DEFAULT_SLOT,
  createSlotContext,
  provide,
  Provider,
  useContextProps,
  type ProvidedValue,
} from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { useEvent, useMergedRefs, useStableBy } from "../shared/utils.ts";
import {
  VirtualRows,
  cellHeight,
  useVirtualizerContext,
  type VirtualCollection,
  scrollable,
} from "../shared/virtualizer/index.ts";
import {
  TreeLayout,
  assertUniqueTreeKeys,
  isBelow,
  treePositions,
  visibleNodes,
} from "./tree-collection.ts";
import { TREE_ITEM_CLASS_NAME, type TreeItemProps, type TreeItemRenderProps } from "./tree-item.ts";
import type { TreeItemContentProps } from "./tree-item-content.ts";
import { useRowClassName } from "../shared/lost-fills.ts";
import { EMPTY_CLASS_NAME } from "../shared/row.ts";
import { createParent } from "../shared/create-parent.ts";

export interface TreeRenderProps extends RenderValues {
  isEmpty: boolean;
  /** A drag would drop on the tree itself. */
  isDropTarget: boolean;
  /** Focus is on one of the rows or something inside one. */
  isFocused: boolean;
  isFocusWithin: boolean;
}

export interface TreeProps<T = object> extends ListCollectionProps<T>, ListBehaviorProps {
  id?: string;
  expandedKeys?: Iterable<Key>;
  defaultExpandedKeys?: Iterable<Key>;
  onExpandedChange?: (keys: Set<Key>) => void;
  /** Runs with the key of a row that is pressed (or Enter) when it has an action rather than a selection. */
  onAction?: (key: Key) => void;
  dragAndDropHooks?: DragAndDropHooks;
  renderEmptyState?: (values: TreeRenderProps) => ReactNode;
  className?: ClassNameProp<TreeRenderProps>;
  style?: StyleProp<TreeRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const TreeContext = createSlotContext<TreeProps<never>, DirectHandle>();

const TREE_CLASS_NAME = "flex flex-col min-w-[20ch] rounded-lg bg-card overflow-hidden";

const INDENT_CELLS = 2;

const treeString = defineStrings("tree", {
  en: { expand: "Expand", collapse: "Collapse" },
  de: { expand: "Erweitern", collapse: "Reduzieren" },
  ja: { expand: "展開", collapse: "折りたたむ" },
  he: { expand: "הרחב", collapse: "כווץ" },
});

function contentOf(node: Node<unknown>): TreeItemContentProps {
  const { rendered } = node;
  return isValidElement<TreeItemContentProps>(rendered) ? rendered.props : {};
}

/** The buttons of a row: all quiet, small and off the Tab walk, since the row is the one Tab stop. */
function rowButtons(row: {
  nodeKey: Key;
  locale: string;
  values: TreeItemRenderProps;
  dnd: CollectionDnd;
  toggle: (key: Key) => void;
}): ProvidedValue {
  const quiet: ButtonProps = {
    variant: "quiet",
    size: "small",
    className: "self-center",
    excludeFromTabOrder: true,
  };
  // The chevron has a colour of its own, which would stay on the focused row's fill.
  const onFocusFill = row.values.isFocusVisible
    ? { className: "self-center text-focus-foreground" }
    : {};
  return provide(ButtonContext, {
    slots: {
      // The other buttons are reached from the row with Left and Right.
      [DEFAULT_SLOT]: quiet,
      chevron: {
        ...quiet,
        isDisabled: row.values.isDisabled,
        ...onFocusFill,
        "aria-label": treeString(row.locale, row.values.isExpanded ? "collapse" : "expand"),
        onPress: () => row.toggle(row.nodeKey),
      },
      drag: { ...row.dnd.dragButtonProps(row.nodeKey), ...quiet },
    },
  });
}

/** Memoised: only rows whose signature changed render on a keypress. */
const TreeRow = memo(function TreeRow(props: {
  node: Node<unknown>;
  manager: CollectionSelectionManager;
  /** {@link itemSignature} of the row: what else it reads from `manager`. */
  signature: string;
  isTabStop: boolean;
  isExpanded: boolean;
  posInSet: number;
  setSize: number;
  onAction: ((key: Key) => void) | undefined;
  toggle: (key: Key) => void;
  itemRef: Ref<DirectHandle>;
  onFocusedLayout: () => void;
  /** Rows of a windowed row; null in a tree that renders every row. */
  height: number | null;
  dnd: CollectionDnd;
}): ReactElement {
  const { node, manager, isExpanded, dnd } = props;
  const { locale } = useLocale();
  const itemProps = propsOf<TreeItemProps>(node);
  const row = useRef<DirectHandle | null>(null);
  const ref = useMergedRefs<DirectHandle>(row, props.itemRef);
  const item = useListItem({
    manager,
    node,
    props: omitUndefined({
      onAction: itemProps.onAction,
      onHoverStart: itemProps.onHoverStart,
      onHoverEnd: itemProps.onHoverEnd,
      onHoverChange: itemProps.onHoverChange,
    }),
    isTabStop: props.isTabStop,
    onAction: props.onAction,
    ref,
    onFocusedLayout: props.onFocusedLayout,
    // Focus already inside the row (the chevron or a button) stays where it is.
    focus: () => {
      if (!isWithin(getFocused(row.current), row.current)) row.current?.focus();
    },
    dnd: dnd.enabled
      ? {
          hostProps: dnd.itemProps(node.key),
          isDragging: dnd.isDragging(node.key),
          isDropTarget: dnd.isDropOn(node.key),
        }
      : undefined,
    defaultClassName: "",
  });
  const hasChildItems = node.hasChildNodes;
  const level = node.level + 1;
  const values: TreeItemRenderProps = {
    ...item.values,
    hasChildItems,
    level,
    isExpanded: hasChildItems && isExpanded,
  };
  const body = contentOf(node);
  const resolved = useRenderProps({
    ...forwardedAttributes(itemProps),
    className: itemProps.className,
    style: itemProps.style,
    values,
    defaultClassName: useRowClassName(TREE_ITEM_CLASS_NAME),
  });
  const inner = useRenderProps({ children: body.children, values });
  const { className, style, children: _children, ...data } = resolved;
  const contexts = [
    rowButtons({
      nodeKey: node.key,
      locale,
      values,
      dnd,
      toggle: props.toggle,
    }),
  ];
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.hostProps,
      "aria-label": itemProps["aria-label"],
      "aria-selected": manager.selectionMode === "none" ? undefined : item.values.isSelected,
      "aria-expanded": hasChildItems ? values.isExpanded : undefined,
      "aria-level": level,
      "aria-posinset": props.posInSet,
      "aria-setsize": props.setSize,
      ...data,
      ...(values.isExpanded ? { "data-expanded": "true" } : {}),
      ...(hasChildItems ? { "data-has-child-items": "true" } : {}),
      "data-level": level,
      className,
      style: props.height === null ? style : { ...style, ...cellHeight(props.height) },
      // Focus inside the row (a click on its chevron) makes it the tree's focused row.
      onFocusWithin: () => {
        if (manager.focusedKey !== node.key) manager.setFocusedKey(node.key);
      },
      role: "treeitem",
      ref: item.ref,
    }),
    level > 1
      ? createElement("div", {
          key: "indent",
          style: { width: `${(level - 1) * INDENT_CELLS}ch`, flexShrink: 0 },
        })
      : null,
    createElement(Provider, { values: contexts }, content(inner.children)),
  );
});

interface TreeViewProps<T> {
  props: TreeProps<T>;
  state: TreeState<T>;
  forwardedRef: Ref<DirectHandle> | undefined;
}

/** Left and Right: expand, collapse, or move to the parent or first child (mirrored in right-to-left). */
function handleSideKey<T>(
  state: TreeState<T>,
  behavior: ListBehavior,
  toggle: (key: Key) => void,
  forward: boolean,
): boolean {
  const { collection, selectionManager: manager } = state;
  const { focusedKey } = manager;
  const node = focusedKey === null ? null : collection.getItem(focusedKey);
  if (focusedKey === null || node === null) return false;
  const row = behavior.items.get(focusedKey);
  const active = getFocused(row ?? null);
  const rowInstance = row === undefined ? undefined : instanceOfHandle(row);
  const inside =
    row !== undefined &&
    isWithin(active, row) &&
    (active === null || instanceOfHandle(active) !== rowInstance);
  const expanded = state.expandedKeys.has(focusedKey);
  if (!node.hasChildNodes) {
    // A row without nested items hands the keys to the buttons inside it.
    if (row !== undefined && forward) return focusNext(row) !== null;
    if (row !== undefined && inside) {
      const previous = focusPrevious(row);
      if (previous === null) row.focus();
      return true;
    }
  }
  if (forward) {
    if (!node.hasChildNodes) return false;
    if (!expanded) toggle(focusedKey);
    else {
      const first = collection.getKeyAfter(focusedKey);
      if (first !== null && collection.getItem(first)?.parentKey === focusedKey) {
        manager.setFocusedKey(first);
      }
    }
    return true;
  }
  if (node.hasChildNodes && expanded) {
    toggle(focusedKey);
    return true;
  }
  if (node.parentKey === null || node.parentKey === undefined) return false;
  manager.setFocusedKey(node.parentKey);
  return true;
}

function behaviorOptions<T>(props: TreeViewProps<T> & { virtual?: VirtualCollection<T> }) {
  const { props: merged, virtual } = props;
  return omitUndefined({
    autoFocus: merged.autoFocus,
    shouldFocusWrap: merged.shouldFocusWrap,
    escapeKeyBehavior: merged.escapeKeyBehavior,
    disallowTypeAhead: merged.disallowTypeAhead,
    disallowSelectAll: merged.disallowSelectAll,
    disabledBehavior: merged.disabledBehavior,
    ref: props.forwardedRef,
    itemLayout: virtual?.itemLayout,
  });
}

function TreeBody<T>(props: TreeViewProps<T> & { virtual?: VirtualCollection<T> }): ReactElement {
  const { props: merged, state, virtual } = props;
  const { direction } = useLocale();
  const behavior = useListBehavior(state, behaviorOptions(props));
  const manager = useLiveManager(state.selectionManager);
  const onAction = useEvent(merged.onAction);
  const rows = useMemo(() => visibleNodes(state.collection), [state.collection]);
  const dnd = useListDnd(state, behavior, {
    hooks: merged.dragAndDropHooks,
    label: merged["aria-label"],
    hasAction: merged.onAction !== undefined,
    keys: () => rows.map((node) => node.key),
    scrollToKey: virtual?.scrollToKey,
  });
  const positions = useMemo(() => treePositions(rows), [rows]);
  // Collapsing an ancestor of the focused row takes focus to the ancestor instead of dropping it.
  const toggle = useEvent((key: Key): void => {
    const { focusedKey } = state.selectionManager;
    if (
      state.expandedKeys.has(key) &&
      focusedKey !== null &&
      isBelow(state.collection, focusedKey, key)
    ) {
      state.selectionManager.setFocusedKey(key);
      // Native focus moves while the ancestor's row is mounted: the focused row's unmount would blur the tree.
      behavior.items.get(key)?.focus();
    }
    state.toggleKey(key);
  });
  const isEmpty = state.collection.size === 0;
  const values: TreeRenderProps = {
    isEmpty,
    isDropTarget: dnd.target?.type === "root",
    isFocused: state.selectionManager.isFocused,
    isFocusWithin: state.selectionManager.isFocused,
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(merged),
    className: merged.className,
    style: merged.style,
    values,
    defaultClassName: TREE_CLASS_NAME,
  });
  const { children: _children, ...rest } = virtual === undefined ? resolved : scrollable(resolved);
  const onKeyDown = (event: DirectKeyEvent): void => {
    const key = event.key.toLowerCase();
    if (
      (key === "arrowleft" || key === "arrowright") &&
      event.modifiers.length === 0 &&
      event.target.kind !== "input" &&
      handleSideKey(state, behavior, toggle, (key === "arrowright") === (direction === "ltr"))
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    behavior.collectionProps.onKeyDown?.(event);
  };
  const row = (node: Node<unknown>, height: number | null): ReactNode => {
    const position = positions.get(node.key);
    const element = createElement(TreeRow, {
      key: node.key,
      node,
      manager,
      signature: `${itemSignature(state.selectionManager, node.key)}|${String(dnd.isDragging(node.key))}${String(dnd.isDropOn(node.key))}`,
      isTabStop: behavior.tabStopKey === node.key,
      isExpanded: state.expandedKeys.has(node.key),
      posInSet: position?.posInSet ?? 1,
      setSize: position?.setSize ?? 1,
      onAction: merged.onAction === undefined ? undefined : onAction,
      toggle,
      itemRef: behavior.itemRef(node.key),
      onFocusedLayout: behavior.onFocusedLayout,
      height,
      dnd,
    });
    if (!dnd.enabled) return element;
    return createElement(
      Fragment,
      { key: node.key },
      dnd.indicator(node.key, "before"),
      element,
      dnd.indicator(node.key, "after"),
    );
  };
  const nodes: ReactNode[] =
    virtual === undefined
      ? rows.map((node) => row(node, null))
      : [
          createElement(VirtualRows<T>, {
            virtual,
            renderItem: (view) => row(view.node, view.height),
          }),
        ];
  if (isEmpty && merged.renderEmptyState !== undefined) {
    nodes.push(
      createElement(
        "div",
        { key: "empty", className: EMPTY_CLASS_NAME },
        content(merged.renderEmptyState(values)),
      ),
    );
  }
  return createParent(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-multiselectable": merged.selectionMode === "multiple" ? true : undefined,
      ...rest,
      ...behavior.collectionProps,
      onKeyDown,
      ...(virtual === undefined ? {} : { onLayoutChange: virtual.scrollProps.onLayoutChange }),
      role: "tree",
      ref: behavior.rootRef,
    }),
    [...nodes, ...dragNodes(dnd)],
  );
}

function WindowedTree<T>(props: TreeViewProps<T>): ReactElement {
  const virtual = useWindowedList(props.state, TreeLayout);
  const { forwardedRef } = props;
  const { ref } = virtual.scrollProps;
  const merged = useMergedRefs<DirectHandle>(forwardedRef, ref);
  return createElement(TreeBody<T>, { ...props, forwardedRef: merged, virtual });
}

function TreeView<T>(props: TreeViewProps<T>): ReactElement {
  const windowed = useVirtualizerContext() !== null;
  return createElement(windowed ? WindowedTree<T> : TreeBody<T>, props);
}

function OwnedTree<T>(props: {
  props: TreeProps<T>;
  forwardedRef: Ref<DirectHandle> | undefined;
}): ReactElement {
  const { props: merged } = props;
  const source = useCollectionSource<T>(merged);
  // `selectionBehavior` is read by the selection state but missing from stately's `TreeProps` type.
  const options = {
    ...source,
    selectionMode: merged.selectionMode ?? "none",
    selectionBehavior: merged.selectionBehavior,
    selectedKeys: merged.selectedKeys,
    defaultSelectedKeys: merged.defaultSelectedKeys,
    onSelectionChange: merged.onSelectionChange,
    disabledKeys: merged.disabledKeys,
    disabledBehavior: merged.disabledBehavior,
    disallowEmptySelection: merged.disallowEmptySelection,
    expandedKeys: merged.expandedKeys,
    defaultExpandedKeys: merged.defaultExpandedKeys,
    onExpandedChange: merged.onExpandedChange,
  } as const;
  const state = useTreeState<T>(omitUndefined(options));
  // The keys are the same until the items are: expanding does not rebuild the nodes, so the walk over every node runs once per source.
  const keyed = useStableBy(state.collection, source);
  useMemo(() => assertUniqueTreeKeys(keyed), [keyed]);
  return createElement(TreeView<T>, {
    props: merged,
    state,
    forwardedRef: props.forwardedRef,
  });
}

/** Right expands or steps into an item; Left collapses or steps to its parent (mirrored in RTL). */
export function Tree<T = object>(props: TreeProps<T>): ReactElement {
  const [merged, ref] = useContextProps(props, TreeContext);
  return createElement(OwnedTree<T>, { props: merged, forwardedRef: ref });
}
