import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  Fragment,
  useLayoutEffect,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
  useEffectEvent,
} from "react";
import { useTableState } from "../shared/lazy-stately.ts";
import type { Key, SortDescriptor, TableState, TableStateProps } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import {
  assertUniqueKeys,
  flattenChildren,
  useCollectionSource,
  type CollectionSelectionManager,
} from "../shared/collections/index.ts";
import {
  dragNodes,
  useCollectionDnd,
  type CollectionDnd,
  type DragAndDropHooks,
} from "../shared/dnd/index.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  content,
  propsOf,
  useLiveManager,
  type ListBehaviorProps,
  type ListCollectionProps,
} from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  forwardedAttributes,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useMergedRefs, useEvent } from "../shared/utils.ts";
import {
  TableLayout,
  VirtualRows,
  useVirtualCollection,
  useVirtualizerContext,
  type VirtualCollection,
  type VirtualizerLayoutClass,
  scrollable,
} from "../shared/virtualizer/index.ts";
import { TableBody, type TableBodyProps } from "./table-body.ts";
import { useTableBehavior } from "./table-behavior.ts";
import {
  SELECTION_SIZING,
  rowKeyOf,
  sizingOf,
  type Sizing,
  type TableCollectionOf,
} from "./table-collection.ts";
import { HeaderRow, TableRow } from "./table-parts.ts";
import { TableHeader } from "./table-header.ts";
import type { ColumnProps } from "./column.ts";
import type { RowProps } from "./row.ts";

export interface TableRenderProps extends RenderValues {
  /** The table has no rows. */
  isEmpty: boolean;
  /** A drag would drop on the table itself. */
  isDropTarget: boolean;
  /** Focus is on a row, a cell or a column header. */
  isFocused: boolean;
  isFocusWithin: boolean;
}

export interface TableProps
  extends Omit<ListCollectionProps<never>, "children" | "items">, ListBehaviorProps {
  id?: string;
  /** A `TableHeader` and a `TableBody`. */
  children?: ReactNode;
  /** The column the rows are sorted by, and the direction. The table does not sort: sort the rows. */
  sortDescriptor?: SortDescriptor;
  /** Runs when a sortable column header is pressed, with the descriptor to sort by next. */
  onSortChange?: (descriptor: SortDescriptor) => void;
  /** Runs with the key of a row that is pressed (or Enter) when it has an action rather than a selection. */
  onRowAction?: (key: Key) => void;
  /** Drag and drop of the rows from `useDragAndDrop`. */
  dragAndDropHooks?: DragAndDropHooks;
  className?: ClassNameProp<TableRenderProps>;
  style?: StyleProp<TableRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Table`: a parent supplies the props of its table. */
export const TableContext = createSlotContext<TableProps, DirectHandle>();

const TABLE_CLASS_NAME =
  "flex flex-col text-foreground rounded-lg border border-border overflow-hidden";

type TableChildren = NonNullable<TableStateProps<object>["children"]>;

/** The header and the body among the children of a table (wrappers expanded, other nodes ignored). */
function tableChildren(children: unknown): TableChildren {
  const elements = flattenChildren(children);
  const header = elements.find(
    (element): element is TableChildren[0] => element.type === TableHeader,
  );
  const body = elements.find((element): element is TableChildren[1] => element.type === TableBody);
  if (header === undefined || body === undefined) {
    throw new Error("A <Table> needs a <TableHeader> and a <TableBody> as children.");
  }
  return [header, body];
}

/** The sizing of every leaf column of the table, selection column included. */
function sizingsOf(collection: TableCollectionOf<object>): readonly Sizing[] {
  return collection.columns.map((column) =>
    propsOf<{ isSelectionCell?: boolean }>(column).isSelectionCell === true
      ? SELECTION_SIZING
      : sizingOf(propsOf<ColumnProps>(column)),
  );
}

/** Everything a row reads from the manager that can change without its node changing. */
function rowSignature(manager: CollectionSelectionManager, key: Key, hasFocus: boolean): string {
  return [
    hasFocus ? manager.childFocusStrategy : "",
    hasFocus && manager.isFocused,
    manager.isSelected(key),
    manager.isDisabled(key),
    manager.canSelectItem(key),
    manager.selectionMode,
    manager.selectionBehavior,
    manager.isEmpty,
  ].join("|");
}

interface TableViewProps {
  props: TableProps;
  state: TableState<object>;
  forwardedRef: Ref<DirectHandle> | undefined;
}

/** Drag and drop of the table's rows; inert without `dragAndDropHooks`. */
function useTableDnd(
  state: TableState<object>,
  behavior: ReturnType<typeof useTableBehavior>,
  props: TableProps,
): CollectionDnd {
  const { locale } = useLocale();
  const { collection } = state;
  return useCollectionDnd({
    hooks: props.dragAndDropHooks,
    keys: () => [...collection.body.childNodes].map((node) => node.key),
    handleOf: (key) => behavior.rows.get(key),
    root: () => behavior.root.current,
    textOf: (key) => collection.getTextValue?.(key) ?? String(key),
    isDisabled: (key) => state.selectionManager.isDisabled(key),
    hasAction: (key) => {
      const node = collection.getItem(key);
      return (
        props.onRowAction !== undefined ||
        (node !== null && propsOf<RowProps>(node).onAction !== undefined)
      );
    },
    manager: state.selectionManager,
    orientation: "vertical",
    label: props["aria-label"] ?? "",
    locale,
  });
}

/** The keyboard-behavior options a table view passes down, with absent ones left out. */
function behaviorOptions(props: TableViewProps & { virtual?: VirtualCollection<object> }) {
  const { props: merged, virtual } = props;
  return omitUndefined({
    autoFocus: merged.autoFocus,
    shouldFocusWrap: merged.shouldFocusWrap,
    escapeKeyBehavior: merged.escapeKeyBehavior,
    disallowTypeAhead: merged.disallowTypeAhead,
    disallowSelectAll: merged.disallowSelectAll,
    disabledBehavior: merged.disabledBehavior ?? "selection",
    ref: props.forwardedRef,
    itemLayout: virtual?.itemLayout,
  });
}

function TableContent(
  props: TableViewProps & { virtual?: VirtualCollection<object> },
): ReactElement {
  const { props: merged, state, virtual } = props;
  const { collection } = state;
  const behavior = useTableBehavior(state, behaviorOptions(props));
  const manager = useLiveManager(state.selectionManager);
  const onAction = useEvent(merged.onRowAction);
  const dnd = useTableDnd(state, behavior, merged);
  const sort = useEvent((column: Key): void => {
    state.sort(column, undefined);
  });
  const sizings = useMemo(() => sizingsOf(collection), [collection]);
  const body = propsOf<TableBodyProps>(collection.body);
  const isEmpty = collection.size === 0;
  const hasSelectionColumn =
    propsOf<{ isSelectionCell?: boolean }>(collection.columns[0] ?? collection.body)
      .isSelectionCell === true;
  const values: TableRenderProps = {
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
    defaultClassName: TABLE_CLASS_NAME,
  });
  const { children: _children, ...rest } = virtual === undefined ? resolved : scrollable(resolved);
  const { focusedKey } = state.selectionManager;
  const focusRow = rowKeyOf(collection, focusedKey);
  const tabRow = rowKeyOf(collection, behavior.tabStopKey);
  const headerRow = (
    node: (typeof collection.headerRows)[number],
    index: number,
    height: number | null,
  ): ReactElement =>
    createElement(HeaderRow, {
      key: node.key,
      node,
      manager: state.selectionManager,
      tabStopKey: behavior.tabStopKey,
      sizings,
      sortDescriptor: state.sortDescriptor,
      sort,
      height,
      top: index * (height ?? 1),
    });
  const row = (node: (typeof collection.headerRows)[number], height: number | null): ReactNode => {
    const hasFocus = focusRow === node.key;
    const element = createElement(TableRow, {
      key: node.key,
      node,
      manager,
      signature: `${rowSignature(state.selectionManager, node.key, hasFocus)}|${String(dnd.isDragging(node.key))}${String(dnd.isDropOn(node.key))}`,
      focusedKey: hasFocus ? focusedKey : null,
      tabStopKey: tabRow === node.key ? behavior.tabStopKey : null,
      rowText: hasSelectionColumn ? (collection.getTextValue?.(node.key) ?? "") : "",
      sizings,
      onAction: merged.onRowAction === undefined ? undefined : onAction,
      rowRef: behavior.rowRef(node.key),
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
      ? [
          ...collection.headerRows.map((node, index) => headerRow(node, index, null)),
          ...[...collection.body.childNodes].map((node) => row(node, null)),
        ]
      : [
          createElement(VirtualRows<object>, {
            virtual,
            renderItem: (view) =>
              view.node.type === "headerrow"
                ? headerRow(view.node, view.node.index, view.height)
                : row(view.node, view.height),
          }),
        ];
  if (isEmpty && body.renderEmptyState !== undefined) {
    nodes.push(createElement("div", { key: "empty" }, content(body.renderEmptyState(values))));
  }
  return createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-multiselectable": merged.selectionMode === "multiple" ? true : undefined,
      ...rest,
      ...behavior.collectionProps,
      ...(virtual === undefined ? {} : { onLayoutChange: virtual.scrollProps.onLayoutChange }),
      role: "grid",
      ref: behavior.rootRef,
    }),
    ...nodes,
    ...dragNodes(dnd),
  );
}

/** The layout of a table under a `Virtualizer`: the enclosing one when it is a `TableLayout`, else `TableLayout` (a list layout would drop the header). */
function layoutOf(layout: VirtualizerLayoutClass | undefined): VirtualizerLayoutClass {
  return layout !== undefined && (layout === TableLayout || layout.prototype instanceof TableLayout)
    ? layout
    : TableLayout;
}

/** A table below a `Virtualizer`: it scrolls and mounts only the header and the rows near its viewport. */
function WindowedTable(props: TableViewProps): ReactElement {
  const { state, forwardedRef } = props;
  const { collection, selectionManager: manager } = state;
  const focusRow = rowKeyOf(collection, manager.focusedKey);
  const virtual = useVirtualCollection<object>({
    collection,
    layout: layoutOf(useVirtualizerContext()?.layout),
    persistedKeys: [focusRow, manager.firstSelectedKey, collection.getFirstKey()],
  });
  // The header sticks over the top rows of the viewport, so a row is revealed below it.
  const revealRow = useEffectEvent((target: Key | null) => {
    const position = target === null ? null : virtual.model.positionOf(target);
    if (position === null) return;
    const header = virtual.views
      .filter((view) => view.node.type === "headerrow")
      .reduce((rows, view) => rows + view.height, 0);
    const { row, rows } = virtual.viewport();
    if (position.y - header < row) virtual.scrollToRow(position.y - header);
    else if (position.y + position.height > row + rows) {
      virtual.scrollToRow(position.y + position.height - rows);
    }
  });
  // Only a move of the focused row scrolls; scrolling by hand must not snap back.
  useLayoutEffect(() => revealRow(focusRow), [focusRow]);
  const { ref } = virtual.scrollProps;
  const merged = useMergedRefs<DirectHandle>(forwardedRef, ref);
  return createElement(TableContent, { ...props, forwardedRef: merged, virtual });
}

function TableView(props: TableViewProps): ReactElement {
  return createElement(useVirtualizerContext() === null ? TableContent : WindowedTable, props);
}

function OwnedTable(props: {
  props: TableProps;
  forwardedRef: Ref<DirectHandle> | undefined;
}): ReactElement {
  const { props: merged } = props;
  const source = useCollectionSource<object>({
    children: merged.children,
    dependencies: merged.dependencies,
  });
  const children = useMemo(() => tableChildren(source.children), [source.children]);
  const selectionMode = merged.selectionMode ?? "none";
  const state = useTableState<object>(
    omitUndefined({
      children,
      selectionMode,
      selectionBehavior: merged.selectionBehavior,
      selectedKeys: merged.selectedKeys,
      defaultSelectedKeys: merged.defaultSelectedKeys,
      onSelectionChange: merged.onSelectionChange,
      disabledKeys: merged.disabledKeys,
      disabledBehavior: merged.disabledBehavior,
      disallowEmptySelection: merged.disallowEmptySelection,
      showSelectionCheckboxes: selectionMode !== "none" && merged.selectionBehavior !== "replace",
      sortDescriptor: merged.sortDescriptor,
      onSortChange: merged.onSortChange,
    }),
  );
  useMemo(() => assertUniqueKeys(state.collection), [state.collection]);
  return createElement(TableView, { props: merged, state, forwardedRef: props.forwardedRef });
}

/**
 * A grid of rows and columns. Tab reaches one stop; the arrow keys move between rows, cells and
 * column headers (Right enters a row, Left leaves it; Up from the first row reaches the header),
 * Home, End, PageUp and PageDown move along the row or the rows, with Ctrl to the table's corners,
 * and typing jumps to a row. Space or a press selects a row per `selectionMode`; Enter on a
 * sortable header sorts. Below a `Virtualizer` with a `TableLayout` only the rows near the
 * viewport are mounted and the header stays at the top.
 */
export function Table(props: TableProps): ReactElement {
  const [merged, ref] = useContextProps(props, TableContext);
  return createElement(OwnedTable, { props: merged, forwardedRef: ref });
}
