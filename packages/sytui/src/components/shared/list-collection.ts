import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useListState } from "./lazy-stately.ts";
import type { Key, ListState, Node, Selection } from "react-stately";
import { instanceOfHandle, type DirectHandle } from "../../react/index.ts";
import {
  ListKeyboardDelegate,
  assertUniqueKeys,
  type ItemLayout,
  itemLayoutOf,
  useCollator,
  useCollectionSource,
  CollectionFilterContext,
  filterNodes,
  useSelectableCollection,
  useSelectableItem,
  type CollectionSelectionManager,
  type CollectionSourceProps,
  type SelectableCollectionResult,
} from "./collections/index.ts";
import type { StateEvent } from "./events.ts";
import { useHover } from "./hover.ts";
import { useCollectionDnd, type CollectionDnd, type DragAndDropHooks } from "./dnd/index.ts";
import { useLocale } from "./i18n.ts";
import {
  forwardedAttributes,
  useRenderProps,
  type ResolvedRenderProps,
  type RenderProps,
  type RenderValues,
} from "./props-render.ts";
import {
  useVirtualCollection,
  type VirtualCollection,
  type VirtualizerLayoutClass,
} from "./virtualizer/virtualizer.ts";
import { useEvent, useHandleRef, useMergedRefs } from "./utils.ts";

/** What the state of a list-like collection (ListBox, GridList, TagList) is built from. */
export interface ListCollectionProps<Item> extends CollectionSourceProps<Item> {
  /** Default `"none"`. */
  selectionMode?: "none" | "single" | "multiple";
  /** `"toggle"` (default) toggles an item on a press; `"replace"` selects only the pressed item, a modifier extends. */
  selectionBehavior?: "toggle" | "replace";
  selectedKeys?: "all" | Iterable<Key>;
  defaultSelectedKeys?: "all" | Iterable<Key>;
  onSelectionChange?: (keys: Selection) => void;
  /** Items that cannot be focused or selected (see `disabledBehavior`). */
  disabledKeys?: Iterable<Key>;
  /** `"all"` (default) also removes disabled items from keyboard navigation; `"selection"` only blocks selecting them. */
  disabledBehavior?: "all" | "selection";
  /** The last selected item cannot be deselected. */
  disallowEmptySelection?: boolean;
}

/** The keyboard options of a list-like collection. */
export interface ListBehaviorProps {
  /** Focus an item when the collection mounts: `true` the first (or first selected), `"last"` the last. */
  autoFocus?: boolean | "first" | "last";
  /** Moving past the last item continues at the first, and the reverse. */
  shouldFocusWrap?: boolean;
  /** What Escape does with a selection. Default `"clearSelection"`. */
  escapeKeyBehavior?: "clearSelection" | "none";
  /** Typing does not move focus to a matching item. */
  disallowTypeAhead?: boolean;
  /** Ctrl+A does not select every item. */
  disallowSelectAll?: boolean;
}

/** The state of a list-like collection built from its props (children, `items`, selection). */
export function useListCollectionState<Item>(props: ListCollectionProps<Item>): ListState<Item> {
  const source = useCollectionSource<Item>(props);
  const matches = useContext(CollectionFilterContext);
  const filter = useMemo(
    () =>
      matches === null
        ? undefined
        : (nodes: Iterable<Node<Item>>): Iterable<Node<Item>> => filterNodes(nodes, matches),
    [matches],
  );
  const state = useListState<Item>(
    omitUndefined({
      ...source,
      filter,
      selectionMode: props.selectionMode ?? "none",
      selectionBehavior: props.selectionBehavior,
      selectedKeys: props.selectedKeys,
      defaultSelectedKeys: props.defaultSelectedKeys,
      onSelectionChange: props.onSelectionChange,
      disabledKeys: props.disabledKeys,
      disabledBehavior: props.disabledBehavior,
      disallowEmptySelection: props.disallowEmptySelection,
    }),
  );
  useMemo(() => assertUniqueKeys(state.collection), [state.collection]);
  return state;
}

export interface ListBehaviorOptions extends ListBehaviorProps {
  /** The arrow keys the collection takes (`"both"` for rows that wrap, like tags). */
  orientation?: "vertical" | "horizontal" | "both";
  /** `"grid"`: items fill rows of several columns, so Up/Down move by visual row. */
  layout?: "stack" | "grid";
  disabledBehavior?: "all" | "selection" | undefined;
  /** The caller's ref to the root element. */
  ref?: Ref<DirectHandle> | undefined;
  /** The item geometry when rows are not all mounted (a windowed list); default measured from the mounted items. */
  itemLayout?: ItemLayout | undefined;
}

export interface ListBehavior {
  /** Spread on the root element. */
  collectionProps: SelectableCollectionResult["collectionProps"];
  /** The one item Tab reaches. */
  tabStopKey: Key | null;
  /** Attach to the root element. */
  rootRef: Ref<DirectHandle> | undefined;
  /** The root's handle once mounted. */
  root: { readonly current: DirectHandle | null };
  /** The handles of the mounted items by key: attach `itemRef(key)` to each item element. */
  items: ReadonlyMap<Key, DirectHandle>;
  itemRef(key: Key): Ref<DirectHandle>;
  /** `onLayoutChange` of the focused item: it reveals the row once the frame that placed it is accepted. */
  onFocusedLayout: () => void;
}

/** Keyboard navigation, focus and item geometry of a list-like collection over its `state`. */
export function useListBehavior<Item>(
  state: ListState<Item>,
  options: ListBehaviorOptions = {},
): ListBehavior {
  const { orientation = "vertical", layout = "stack" } = options;
  const { direction } = useLocale();
  const collator = useCollator();
  const root = useHandleRef();
  const [handles] = useState(() => new Map<Key, DirectHandle>());
  const [callbacks] = useState(() => new Map<Key, Ref<DirectHandle>>());
  const external = options.ref;
  const pageSize = useEvent(() => Math.max(1, root.current?.getRect()?.height ?? 1));
  const rootRef = useMergedRefs<DirectHandle>(root, external);
  const measured = useMemo(() => itemLayoutOf(handles, root), [handles, root]);
  const itemLayout = options.itemLayout ?? measured;
  const delegate = useMemo(
    () =>
      new ListKeyboardDelegate({
        collection: state.collection,
        disabledKeys: state.disabledKeys,
        disabledBehavior: options.disabledBehavior,
        collator,
        direction,
        layout,
        orientation: orientation === "horizontal" ? "horizontal" : "vertical",
        itemLayout,
        getPageSize: pageSize,
      }),
    [
      state.collection,
      state.disabledKeys,
      options.disabledBehavior,
      collator,
      direction,
      layout,
      orientation,
      itemLayout,
      pageSize,
    ],
  );
  const { collectionProps, tabStopKey } = useSelectableCollection({
    selectionManager: state.selectionManager,
    keyboardDelegate: delegate,
    autoFocus: options.autoFocus,
    shouldFocusWrap: options.shouldFocusWrap,
    escapeKeyBehavior: options.escapeKeyBehavior,
    disallowTypeAhead: options.disallowTypeAhead,
    disallowSelectAll: options.disallowSelectAll,
    orientation,
    direction,
  });
  // Arrow keys (also with virtual focus, where nothing scrolls natively) keep the focused row inside the scrolled box.
  const { focusedKey } = state.selectionManager;
  const pendingReveal = useRef(false);
  const unplaced = useRef(false);
  const shownCollection = useRef(state.collection);
  const reveal = useEvent((): void => {
    const box = root.current?.getRect();
    const row = focusedKey === null ? undefined : handles.get(focusedKey)?.getRect();
    const scrolled = root.current?.getScroll();
    if (!pendingReveal.current || !box || !row || !scrolled) return;
    pendingReveal.current = false;
    // Positions inside the scrolled content: a key press ahead of the last frame still lands the row.
    const top = row.row - box.row + scrolled.offset.row;
    const bottom = top + row.height;
    const offset = scrolled.offset.row;
    if (top < offset || row.height > box.height) root.current?.scrollTo(top);
    else if (bottom > offset + box.height) root.current?.scrollTo(bottom - box.height);
  });
  useLayoutEffect(() => {
    pendingReveal.current = focusedKey !== null;
  }, [focusedKey]);
  useLayoutEffect(() => {
    if (shownCollection.current !== state.collection) {
      shownCollection.current = state.collection;
      unplaced.current = true;
      pendingReveal.current = focusedKey !== null;
    }
    // Changed items (a filter) are still where the last accepted frame placed them, maybe for a
    // few commits: the focused row's layout change once it is placed reveals it instead.
    if (!unplaced.current) reveal();
  });
  const onFocusedLayout = useEvent((): void => {
    unplaced.current = false;
    reveal();
  });
  const itemRef = (key: Key): Ref<DirectHandle> => {
    const known = callbacks.get(key);
    if (known !== undefined) return known;
    const callback = (handle: DirectHandle | null): void => {
      if (handle === null) {
        handles.delete(key);
        callbacks.delete(key);
      } else {
        handles.set(key, handle);
      }
    };
    callbacks.set(key, callback);
    return callback;
  };
  return {
    collectionProps,
    tabStopKey,
    rootRef,
    root,
    items: handles,
    itemRef,
    onFocusedLayout,
  };
}

/** What a list item's `className`, `style` and `children` functions receive. */
export interface ListItemRenderValues extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isSelected: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  selectionMode: "none" | "single" | "multiple";
  selectionBehavior: "toggle" | "replace";
  /** A press selects the item. */
  allowsSelection: boolean;
  /** A press (or Enter) runs the item's action. */
  hasAction: boolean;
}

/** The props every list item (`ListBoxItem`, `GridListItem`, `Tag`) accepts. */
export interface ListItemProps extends RenderProps<ListItemRenderValues> {
  /** The item's key; unique in the collection. */
  id?: Key;
  /** The text typeahead matches; defaults to string children, then `aria-label`. */
  textValue?: string;
  "aria-label"?: string;
  isDisabled?: boolean;
  /** Runs when the item is pressed or Enter is pressed on it (alongside the collection's `onAction`). */
  onAction?: () => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
}

export interface ListItemInput {
  manager: CollectionSelectionManager;
  node: Node<unknown>;
  /** The element props of the item (`node.props`). */
  props: ListItemProps;
  isTabStop: boolean;
  /** The collection's own `onAction`. */
  onAction?: ((key: Key) => void) | undefined;
  /** Hovering the item moves the collection's focus to it, as the arrow keys do. */
  focusOnHover?: boolean | undefined;
  ref?: Ref<DirectHandle> | undefined;
  /** {@link ListBehavior.onFocusedLayout}, attached while the item is focused. */
  onFocusedLayout?: (() => void) | undefined;
  /** Moves native focus to the item; rows with focusable content override it. */
  focus?: (() => void) | undefined;
  /** Drag and drop of the item: the host props that start a drag, and whether it is dragged or the drop would land on it. */
  dnd?:
    | { hostProps: Record<string, unknown>; isDragging: boolean; isDropTarget: boolean }
    | undefined;
  defaultClassName: string;
}

export interface ListItem {
  /** Press, focus and hover props for the item's host element. */
  hostProps: Record<string, unknown>;
  ref: Ref<DirectHandle> | undefined;
  values: ListItemRenderValues;
  /** `className`, `style`, `children` and the `data-*` attributes of `values`. */
  resolved: ResolvedRenderProps;
}

/** Selection, press, hover and render props of one item of a list-like collection. */
export function useListItem(input: ListItemInput): ListItem {
  const { manager, node, props } = input;
  const own = props.onAction;
  const collection = input.onAction;
  const selectable = useSelectableItem({
    selectionManager: manager,
    key: node.key,
    isTabStop: input.isTabStop,
    onAction:
      own === undefined && collection === undefined
        ? undefined
        : () => {
            own?.();
            collection?.(node.key);
          },
    focus: input.focus,
    ref: input.ref,
  });
  const { hoverProps, isHovered } = useHover(
    omitUndefined({
      isDisabled: selectable.isDisabled,
      onHoverStart: (event: StateEvent) => {
        if (input.focusOnHover === true) {
          manager.setFocused(true);
          manager.setFocusedKey(node.key);
        }
        props.onHoverStart?.(event);
      },
      onHoverEnd: props.onHoverEnd,
      onHoverChange: props.onHoverChange,
    }),
  );
  const values: ListItemRenderValues = {
    isHovered,
    isDragging: input.dnd?.isDragging ?? false,
    isDropTarget: input.dnd?.isDropTarget ?? false,
    isPressed: selectable.isPressed,
    isSelected: selectable.isSelected,
    isFocused: selectable.isFocused,
    isFocusVisible: selectable.isFocusVisible,
    isDisabled: selectable.isDisabled,
    selectionMode: manager.selectionMode,
    selectionBehavior: manager.selectionBehavior,
    allowsSelection: selectable.allowsSelection,
    hasAction: selectable.hasAction,
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(props),
    className: props.className,
    style: props.style,
    children: props.children,
    values,
    defaultClassName: input.defaultClassName,
  });
  return {
    hostProps: {
      ...selectable.itemProps,
      ...hoverProps,
      ...input.dnd?.hostProps,
      onLayoutChange: selectable.isFocused ? input.onFocusedLayout : undefined,
    },
    ref: selectable.ref,
    values,
    resolved,
  };
}

/**
 * A selection manager of constant identity that always answers from the latest one. A memoised
 * item holds it, so its press handlers act on the current selection although the item did not
 * re-render; pair it with {@link itemSignature}, which says when the item must.
 */
export function useLiveManager(manager: CollectionSelectionManager): CollectionSelectionManager {
  const latest = useRef(manager);
  latest.current = manager;
  // The proxy never reads its target; the first manager only gives it the type.
  const [live] = useState(
    () =>
      new Proxy(manager, {
        get: (_target, name) => {
          const value: unknown = Reflect.get(latest.current, name);
          return typeof value === "function"
            ? (...args: unknown[]): unknown => Reflect.apply(value, latest.current, args)
            : value;
        },
      }),
  );
  return live;
}

/**
 * Everything {@link useListItem} reads from the manager for `key` that can change without the
 * item's node changing: an item whose signature is unchanged renders the same, so a list
 * re-renders only the rows a keypress touched.
 */
export function itemSignature(manager: CollectionSelectionManager, key: Key): string {
  const focused = manager.isFocused && manager.focusedKey === key;
  return [
    focused ? manager.childFocusStrategy : "",
    manager.isSelected(key),
    manager.isDisabled(key),
    manager.canSelectItem(key),
    manager.selectionMode,
    manager.selectionBehavior,
    manager.isEmpty,
  ].join("|");
}

/**
 * The windowed view of a list under a `Virtualizer`: only the rows near the viewport are
 * mounted, plus the focused row, the selected row Tab reaches and the first row. Focus moving
 * to a row outside the viewport scrolls to it.
 */
export function useWindowedList<Item>(
  state: ListState<Item>,
  /** The layout when the rows are not the collection's top-level nodes (a tree's visible rows); default the enclosing `Virtualizer`'s. */
  layout?: VirtualizerLayoutClass,
): VirtualCollection<Item> {
  const { collection, selectionManager: manager } = state;
  const { focusedKey } = manager;
  const virtual = useVirtualCollection<Item>({
    collection,
    ...(layout === undefined ? {} : { layout }),
    persistedKeys: [focusedKey, manager.firstSelectedKey, collection.getFirstKey()],
  });
  const { scrollToKey } = virtual;
  useLayoutEffect(() => {
    if (focusedKey !== null) scrollToKey(focusedKey);
  }, [focusedKey, scrollToKey]);
  return virtual;
}

/** Text content as a `text` element; elements and fragments pass through. */
export function content(children: ReactNode): ReactNode {
  return typeof children === "string" || typeof children === "number"
    ? createElement("span", null, String(children))
    : children;
}

/** Whether `inner` is `outer` or inside it. */
export function isWithin(
  inner: DirectHandle | null,
  outer: DirectHandle | null | undefined,
): boolean {
  const target = outer === null || outer === undefined ? undefined : instanceOfHandle(outer);
  if (target === undefined) return false;
  let at = inner === null ? null : (instanceOfHandle(inner) ?? null);
  while (at !== null) {
    if (at === target) return true;
    at = at.parent;
  }
  return false;
}

/** The element props of an item or section node, as the props type its component declares. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the props type its component declares
export function propsOf<Props extends object>(node: Node<unknown>): Props {
  const props: unknown = node.props;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the builder stored the element's own props on the node
  return (typeof props === "object" && props !== null ? props : {}) as Props;
}

/** The keys of a collection's items in order, those inside sections included. */
function itemKeys<Item>(collection: ListState<Item>["collection"]): Key[] {
  const keys: Key[] = [];
  for (const node of collection) {
    if (node.type === "item") keys.push(node.key);
    else for (const child of collection.getChildren?.(node.key) ?? []) keys.push(child.key);
  }
  return keys;
}

/** Drag and drop of a list-like collection over its `state` and `behavior`; inert without `hooks`. */
export function useListDnd<Item>(
  state: ListState<Item>,
  behavior: ListBehavior,
  input: {
    hooks: DragAndDropHooks | undefined;
    orientation?: "horizontal" | "vertical";
    label: string | undefined;
    /** The collection has an `onAction`. */
    hasAction: boolean;
    /** The keys of the rendered items in order, when they are not the collection's items (a tree's visible rows). */
    keys?: () => readonly Key[];
  },
): CollectionDnd {
  const { locale } = useLocale();
  return useCollectionDnd({
    hooks: input.hooks,
    keys: input.keys ?? ((): readonly Key[] => itemKeys(state.collection)),
    handleOf: (key) => behavior.items.get(key),
    root: () => behavior.root.current,
    textOf: (key) => state.collection.getItem(key)?.textValue ?? String(key),
    isDisabled: (key) => state.selectionManager.isDisabled(key),
    hasAction: (key) => {
      const node = state.collection.getItem(key);
      return (
        input.hasAction || (node !== null && propsOf<ListItemProps>(node).onAction !== undefined)
      );
    },
    manager: state.selectionManager,
    orientation: input.orientation ?? "vertical",
    label: input.label ?? "",
    locale,
  });
}
