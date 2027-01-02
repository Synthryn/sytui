import { watchHandlerProps } from "../../handler-errors.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useContext,
  useEffect,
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
import { focusedAheadOfView } from "../../react/direct/public-instance.ts";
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
import { useEvent, useHandleRef, useKeyedHandles, useMergedRefs } from "./utils.ts";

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

export function useListCollectionState<Item>(given: ListCollectionProps<Item>): ListState<Item> {
  const props = watchHandlerProps(given);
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
  ref?: Ref<DirectHandle> | undefined;
  /** The item geometry when rows are not all mounted (a windowed list); default measured from the mounted items. */
  itemLayout?: ItemLayout | undefined;
  /** Shared with a windowed list's own reveal; default the list's alone. */
  pointedKey?: PointedKey | undefined;
}

/** The focused key the pointer set, until the commit that carries it has passed: nothing scrolls to it. */
export interface PointedKey {
  set: (key: Key | null) => void;
  is: (key: Key | null) => boolean;
}

export function usePointedKey(): PointedKey {
  const [pointed] = useState((): PointedKey => {
    let held: Key | null = null;
    return {
      set: (key) => {
        held = key;
      },
      is: (key) => key !== null && held === key,
    };
  });
  return pointed;
}

export interface ListBehavior {
  collectionProps: SelectableCollectionResult["collectionProps"];
  tabStopKey: Key | null;
  rootRef: Ref<DirectHandle> | undefined;
  root: { readonly current: DirectHandle | null };
  /** The handles of the mounted items by key: attach `itemRef(key)` to each item element. */
  items: ReadonlyMap<Key, DirectHandle>;
  itemRef(key: Key): Ref<DirectHandle>;
  /** `onLayoutChange` of the focused item: it reveals the row once the frame that placed it is accepted. */
  onFocusedLayout: () => void;
  /** An item's `onPointerFocus`: a focused key the pointer set is not revealed. */
  onPointerFocus: (key: Key) => void;
}

export function useListBehavior<Item>(
  state: ListState<Item>,
  options: ListBehaviorOptions = {},
): ListBehavior {
  const { orientation = "vertical", layout = "stack" } = options;
  const { direction } = useLocale();
  const collator = useCollator();
  const root = useHandleRef();
  const { handles, refOf: itemRef } = useKeyedHandles();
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
    root,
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
  const ownPointedKey = usePointedKey();
  const pointed = options.pointedKey ?? ownPointedKey;
  const unplaced = useRef(false);
  const shownCollection = useRef(state.collection);
  const reveal = useEvent((): void => {
    const box = root.current?.getRect();
    const item = focusedKey === null ? undefined : handles.get(focusedKey);
    const row = item?.getRect();
    const scrolled = root.current?.getScroll();
    if (!pendingReveal.current || !box || !row || !scrolled) return;
    pendingReveal.current = false;
    // A list that shows all of itself may sit in a box that scrolls, such as its popover.
    if (scrolled.extent.height <= box.height) {
      if (!focusedAheadOfView(item ?? null)) item?.scrollIntoView({ block: "nearest" });
      return;
    }
    // Positions inside the scrolled content: a key press ahead of the last frame still lands the row.
    const top = row.row - box.row + scrolled.offset.row;
    const bottom = top + row.height;
    const offset = scrolled.offset.row;
    if (top < offset || row.height > box.height) root.current?.scrollTo(top);
    else if (bottom > offset + box.height) root.current?.scrollTo(bottom - box.height);
  });
  // Only a move of the focused key owes a reveal: rows rendered again stay where they were scrolled.
  useLayoutEffect(() => {
    pendingReveal.current = focusedKey !== null && !pointed.is(focusedKey);
  }, [focusedKey, pointed]);
  // Past every layout effect of the commit that moved the key, a windowed list's included.
  useEffect(() => {
    pointed.set(null);
  });
  useLayoutEffect(() => {
    if (shownCollection.current !== state.collection) {
      shownCollection.current = state.collection;
      unplaced.current = true;
    }
    // Changed items (a filter) are still where the last accepted frame placed them, maybe for a
    // few commits: the focused row's layout change once it is placed reveals it instead.
    if (!unplaced.current) reveal();
  });
  const onFocusedLayout = useEvent((): void => {
    unplaced.current = false;
    reveal();
  });
  return {
    collectionProps,
    tabStopKey,
    rootRef,
    root,
    items: handles,
    itemRef,
    onFocusedLayout,
    onPointerFocus: pointed.set,
  };
}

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
  /** Not a prop: running an item is `onAction`, choosing it `onSelectionChange` on its collection. */
  onClick?: "SyTUI has no onClick: use onAction or onSelectionChange";
}

export interface ListItemInput {
  manager: CollectionSelectionManager;
  node: Node<unknown>;
  props: ListItemProps;
  isTabStop: boolean;
  onAction?: ((key: Key) => void) | undefined;
  /** Hovering the item moves the collection's focus to it, as the arrow keys do. */
  focusOnHover?: boolean | undefined;
  ref?: Ref<DirectHandle> | undefined;
  onFocusedLayout?: (() => void) | undefined;
  onPointerFocus?: ((key: Key) => void) | undefined;
  /** Moves native focus to the item; rows with focusable content override it. */
  focus?: (() => void) | undefined;
  dnd?:
    | { hostProps: Record<string, unknown>; isDragging: boolean; isDropTarget: boolean }
    | undefined;
  defaultClassName: string;
}

export interface ListItem {
  hostProps: Record<string, unknown>;
  ref: Ref<DirectHandle> | undefined;
  values: ListItemRenderValues;
  resolved: ResolvedRenderProps;
}

const both = (a?: () => void, b?: () => void): (() => void) | undefined =>
  a === undefined || b === undefined
    ? (a ?? b)
    : () => {
        a();
        b();
      };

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
    onPointerFocus: input.onPointerFocus,
  });
  const { hoverProps, isHovered } = useHover(
    omitUndefined({
      isDisabled: selectable.isDisabled,
      onHoverStart: (event: StateEvent) => {
        if (input.focusOnHover === true && event.keyboardScroll !== true) {
          selectable.focusByPointer();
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
      onLayoutChange: both(
        selectable.isFocused ? input.onFocusedLayout : undefined,
        handlerOf(input.dnd?.hostProps["onLayoutChange"]),
      ),
    },
    ref: selectable.ref,
    values,
    resolved,
  };
}

/**
 * A manager of constant identity that reads the latest one, so a memoised item's handlers see the
 * current selection. {@link itemSignature} says when the item must re-render.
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

/** Covers everything {@link useListItem} reads for `key` that can change while its node does not. */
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

/** Mounts only the rows near the viewport, plus the focused, first selected and first rows. */
export function useWindowedList<Item>(
  state: ListState<Item>,
  /** The layout when the rows are not the collection's top-level nodes (a tree's visible rows); default the enclosing `Virtualizer`'s. */
  layout?: VirtualizerLayoutClass,
  /** A row the pointer focused is under the pointer already, so nothing scrolls to it. */
  pointed?: PointedKey,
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
    if (focusedKey !== null && pointed?.is(focusedKey) !== true) scrollToKey(focusedKey);
  }, [focusedKey, scrollToKey, pointed]);
  return virtual;
}

/** Text content as a `text` element; elements and fragments pass through. */
export function content(children: ReactNode): ReactNode {
  return typeof children === "string" || typeof children === "number"
    ? createElement("span", null, String(children))
    : children;
}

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

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the props type its component declares
export function propsOf<Props extends object>(node: Node<unknown>): Props {
  const props: unknown = node.props;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the builder stored the element's own props on the node
  return (typeof props === "object" && props !== null ? watchHandlerProps(props) : {}) as Props;
}

const isHandler = (value: unknown): value is () => void => typeof value === "function";
const handlerOf = (value: unknown) => (isHandler(value) ? value : undefined);

function itemKeys<Item>(collection: ListState<Item>["collection"]): Key[] {
  const keys: Key[] = [];
  for (const node of collection) {
    if (node.type === "item") keys.push(node.key);
    else for (const child of collection.getChildren?.(node.key) ?? []) keys.push(child.key);
  }
  return keys;
}

export function useListDnd<Item>(
  state: ListState<Item>,
  behavior: ListBehavior,
  input: {
    hooks: DragAndDropHooks | undefined;
    orientation?: "horizontal" | "vertical";
    label: string | undefined;
    hasAction: boolean;
    /** The keys of the rendered items in order, when they are not the collection's items (a tree's visible rows). */
    keys?: () => readonly Key[];
    /** A windowed list's own reveal, for rows that are not mounted. */
    scrollToKey?: ((key: Key) => void) | undefined;
  },
): CollectionDnd {
  const { locale, direction } = useLocale();
  return useCollectionDnd({
    hooks: input.hooks,
    keys: input.keys ?? ((): readonly Key[] => itemKeys(state.collection)),
    handleOf: (key) => behavior.items.get(key),
    scrollToKey: input.scrollToKey,
    coveredRows: () => 0,
    root: () => behavior.root.current,
    textOf: (key) => state.collection.getItem(key)?.textValue ?? String(key),
    isDisabled: (key) => state.selectionManager.isDisabled(key),
    parentOf: (key) => state.collection.getItem(key)?.parentKey ?? null,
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
    direction,
  });
}
