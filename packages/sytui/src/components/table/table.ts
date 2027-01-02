import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  Fragment,
  useLayoutEffect,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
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
import { cn } from "../../jsx/class-names.ts";
import { useMergedRefs, useEvent } from "../shared/utils.ts";
import {
  TableLayout,
  VirtualRows,
  useVirtualCollection,
  useVirtualizerContext,
  type VirtualCollection,
  type VirtualizerLayoutClass,
  scrollable,
  SCROLLS_ROWS,
} from "../shared/virtualizer/index.ts";
import { TableBody, type TableBodyProps } from "./table-body.ts";
import { useTableBehavior } from "./table-behavior.ts";
import {
  SELECTION_SIZING,
  rowKeyOf,
  sizingOf,
  withHeaderMinimum,
  naturalCells,
  type Sizing,
  type TableCollectionOf,
} from "./table-collection.ts";
import { useColumnWidths } from "./column-resizer.ts";
import { HeaderRow, TableRow } from "./table-parts.ts";
import { TableHeader, type TableHeaderProps } from "./table-header.ts";
import type { ColumnProps } from "./column.ts";
import type { RowProps } from "./row.ts";
import { createParent } from "../shared/create-parent.ts";

export interface TableRenderProps extends RenderValues {
  isEmpty: boolean;
  /** A drag would drop on the table itself. */
  isDropTarget: boolean;
  /** Focus is on a row, a cell or a column header. */
  isFocused: boolean;
  isFocusWithin: boolean;
}

export type TableSize = "small" | "default" | "large";

export interface TableProps
  extends Omit<ListCollectionProps<never>, "children" | "items">, ListBehaviorProps {
  id?: string;
  /** The height of the rows: `small` drops the lines between them, `large` adds a row above and below. Default `"default"`. */
  size?: TableSize;
  children?: ReactNode;
  /** The column the rows are sorted by, and the direction. The table does not sort: sort the rows. */
  sortDescriptor?: SortDescriptor;
  /** Runs when a sortable column header is pressed, with the descriptor to sort by next. */
  onSortChange?: (descriptor: SortDescriptor) => void;
  /** Runs with the key of a row that is pressed (or Enter) when it has an action rather than a selection. */
  onRowAction?: (key: Key) => void;
  /** Runs as a `ColumnResizer` resizes, with every resized column's width in cells. */
  onResize?: (widths: ReadonlyMap<Key, number>) => void;
  dragAndDropHooks?: DragAndDropHooks;
  className?: ClassNameProp<TableRenderProps>;
  style?: StyleProp<TableRenderProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const TableContext = createSlotContext<TableProps, DirectHandle>();

const TABLE_CLASS_NAME =
  "flex flex-col text-foreground rounded-lg border border-border overflow-hidden";

type TableChildren = NonNullable<TableStateProps<object>["children"]>;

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

function sizingsOf(
  collection: TableCollectionOf<object>,
  resized: ReadonlyMap<Key, number>,
): readonly Sizing[] {
  return collection.columns.map((column) => {
    if (propsOf<{ isSelectionCell?: boolean }>(column).isSelectionCell === true) {
      return SELECTION_SIZING;
    }
    const props = propsOf<ColumnProps>(column);
    // A `width` of the column's own wins over what the user dragged.
    const cells = props.width === undefined ? resized.get(column.key) : undefined;
    const sizing = sizingOf(cells === undefined ? props : { ...props, width: cells });
    return withHeaderMinimum(sizing, column.textValue, props.allowsSorting === true);
  });
}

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
  headerClassName: string | undefined;
  props: TableProps;
  state: TableState<object>;
  forwardedRef: Ref<DirectHandle> | undefined;
}

function useTableDnd(
  state: TableState<object>,
  behavior: ReturnType<typeof useTableBehavior>,
  props: TableProps,
  virtual: VirtualCollection<object> | undefined,
): CollectionDnd {
  const { locale, direction } = useLocale();
  const { collection } = state;
  return useCollectionDnd({
    hooks: props.dragAndDropHooks,
    keys: () => [...collection.body.childNodes].map((node) => node.key),
    handleOf: (key) => behavior.rows.get(key),
    scrollToKey: virtual?.scrollToKey,
    coveredRows: () =>
      collection.headerRows.reduce(
        (rows, node) => rows + (behavior.rows.get(node.key)?.getRect()?.height ?? 0),
        0,
      ),
    root: () => behavior.root.current,
    textOf: (key) => collection.getTextValue?.(key) ?? String(key),
    isDisabled: (key) => state.selectionManager.isDisabled(key),
    parentOf: (key) => collection.getItem(key)?.parentKey ?? null,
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
    direction,
  });
}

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

/** A flex item's width comes from its content, and cells that share the free space give none. */
function widthKeeper(cells: number): ReactElement {
  return createElement("div", {
    key: "natural-width",
    "aria-hidden": true,
    style: { width: `${String(cells)}ch`, maxWidth: "100%", height: 0, flexShrink: 0 },
  });
}

/** The empty state stands where a cell's text would. */
function emptyState(state: ReactNode): ReactElement {
  return createElement(
    "div",
    { key: "empty", className: "px-2 text-muted-foreground" },
    content(state),
  );
}

/** A windowed table is not measured: that would read every row, and its box gives it its size. */
function useNaturalCells(
  measured: boolean,
  collection: TableCollectionOf<object>,
  sizings: readonly Sizing[],
): number {
  return useMemo(
    () => (measured ? naturalCells(collection, sizings) : 0),
    [measured, collection, sizings],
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

function TableContent(
  props: TableViewProps & { virtual?: VirtualCollection<object> },
): ReactElement {
  const { props: merged, state, virtual } = props;
  const { collection } = state;
  const behavior = useTableBehavior(state, behaviorOptions(props));
  const manager = useLiveManager(state.selectionManager);
  const onAction = useEvent(merged.onRowAction);
  const dnd = useTableDnd(state, behavior, merged, virtual);
  const sort = useEvent((column: Key): void => {
    state.sort(column, undefined);
  });
  const columns = useColumnWidths(merged.onResize);
  const sizings = useMemo(
    () => sizingsOf(collection, columns.widths),
    [collection, columns.widths],
  );
  const natural = useNaturalCells(virtual === undefined, collection, sizings);
  const body = propsOf<TableBodyProps>(collection.body);
  const isEmpty = collection.size === 0;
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
  const isOverRows = virtual !== undefined || SCROLLS_ROWS.test(resolved.className ?? "");
  const tabRow = rowKeyOf(collection, behavior.tabStopKey);
  // Rows pass under a header that takes this fill: one colour for both, unless the classes name another.
  if (isOverRows) rest.className = cn("bg-background", rest.className);
  const headerRow = (
    node: (typeof collection.headerRows)[number],
    index: number,
    height: number | null,
  ): ReactElement =>
    createElement(HeaderRow, {
      key: node.key,
      node,
      manager: state.selectionManager,
      // With no rows the header is what Tab reaches.
      tabStopKey: behavior.tabStopKey ?? collection.columns[0]?.key ?? null,
      className: props.headerClassName,
      size: merged.size ?? "default",
      sizings,
      sortDescriptor: state.sortDescriptor,
      sort,
      widthOf: columns.widthOf,
      resize: columns.resize,
      height,
      top: index * (height ?? 1),
      isOverRows,
      rowRef: behavior.rowRef(node.key),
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
      rowText: collection.getTextValue?.(node.key) ?? "",
      size: merged.size ?? "default",
      sizings,
      onAction: merged.onRowAction === undefined ? undefined : onAction,
      rowRef: behavior.rowRef(node.key),
      height,
      dnd,
    });
    return dnd.enabled ? betweenDropTargets(dnd, node.key, element) : element;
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
    nodes.push(emptyState(body.renderEmptyState(values)));
  }
  if (natural > 0) nodes.unshift(widthKeeper(natural));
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
      ...(virtual === undefined ? {} : { onLayoutChange: virtual.scrollProps.onLayoutChange }),
      role: "grid",
      ref: behavior.rootRef,
    }),
    [...nodes, ...dragNodes(dnd)],
  );
}

/** A list layout would drop the header, so anything but a `TableLayout` becomes one. */
function layoutOf(layout: VirtualizerLayoutClass | undefined): VirtualizerLayoutClass {
  return layout !== undefined && (layout === TableLayout || layout.prototype instanceof TableLayout)
    ? layout
    : TableLayout;
}

function WindowedTable(props: TableViewProps): ReactElement {
  const { state, forwardedRef } = props;
  const { collection, selectionManager: manager } = state;
  const focusRow = rowKeyOf(collection, manager.focusedKey);
  const context = useVirtualizerContext();
  const virtual = useVirtualCollection<object>({
    collection,
    layout: layoutOf(context?.layout),
    // The header's names and the line under them, as in a table that renders every row.
    layoutOptions: {
      ...context?.layoutOptions,
      headingHeight: context?.layoutOptions?.headingHeight ?? 2,
    },
    persistedKeys: [focusRow, manager.firstSelectedKey, collection.getFirstKey()],
  });
  // Only a move of the focused row scrolls; scrolling by hand must not snap back.
  const { scrollToKey } = virtual;
  useLayoutEffect(() => {
    if (focusRow !== null) scrollToKey(focusRow);
  }, [focusRow, scrollToKey]);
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
  const headerClassName = (children[0].props as TableHeaderProps).className;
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
  return createElement(TableView, {
    props: merged,
    state,
    forwardedRef: props.forwardedRef,
    headerClassName,
  });
}

/**
 * Tab reaches one stop and the arrow keys move between rows, cells and column headers. Below a
 * `Virtualizer` only the rows near the viewport are mounted and the header stays at the top.
 */
export function Table(props: TableProps): ReactElement {
  const [merged, ref] = useContextProps(props, TableContext);
  return createElement(OwnedTable, { props: merged, forwardedRef: ref });
}
