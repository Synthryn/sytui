import {
  createElement,
  memo,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactElement,
  type Ref,
  useEffectEvent,
} from "react";
import type { Key, Node, SortDescriptor } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { getFocused } from "../../direct-focus.ts";
import { ButtonContext } from "../button/button.ts";
import { Checkbox, CheckboxContext } from "../checkbox/checkbox.ts";
import { useSelectableItem, type CollectionSelectionManager } from "../shared/collections/index.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { mirrorRow, useLocale } from "../shared/i18n.ts";
import type { CollectionDnd } from "../shared/dnd/index.ts";
import { content, isWithin, propsOf, useListItem } from "../shared/list-collection.ts";
import { usePress } from "../shared/press.ts";
import { forwardedAttributes, toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";
import { DEFAULT_SLOT, provide, Provider } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { cellHeight } from "../shared/virtualizer/index.ts";
import {
  CELL_CLASS_NAME,
  SELECTION_CELL_CLASS_NAME,
  type CellProps,
  type CellRenderProps,
} from "./cell.ts";
import { COLUMN_CLASS_NAME, type ColumnProps, type ColumnRenderProps } from "./column.ts";
import { ROW_CLASS_NAME, type RowProps } from "./row.ts";
import { TABLE_HEADER_CLASS_NAME } from "./table-header.ts";
import { cellStyle, columnSpan, columnStart, type Sizing } from "./table-collection.ts";

const tableString = defineStrings<"select" | "selectAll">({
  en: { select: "Select", selectAll: "Select all" },
  de: { select: "Auswählen", selectAll: "Alle auswählen" },
  ja: { select: "選択", selectAll: "すべて選択" },
  he: { select: "בחר", selectAll: "בחר הכול" },
});

/** The selection column's cells: the table adds them for a selectable table. */
function isSelectionCell(node: Node<unknown>): boolean {
  return propsOf<{ isSelectionCell?: boolean }>(node).isSelectionCell === true;
}

/** The style of a cell or header cell: the share of the row of the columns it spans. */
function spanStyle(sizings: readonly Sizing[], node: Node<unknown>): CSSProperties {
  const start = columnStart(node);
  return cellStyle(sizings.slice(start, start + columnSpan(node)));
}

interface CellViewProps {
  node: Node<unknown>;
  row: Node<unknown>;
  /** The row's text: what its selection checkbox is named after. */
  rowText: string;
  manager: CollectionSelectionManager;
  isTabStop: boolean;
  sizings: readonly Sizing[];
  onAction: ((key: Key) => void) | undefined;
  /** The props of the row's `Button slot="drag"`, when the table has drag and drop. */
  drag: Record<string, unknown> | undefined;
}

/** One cell of a body row: a focus stop that selects and acts for its row. */
function TableCell(props: CellViewProps): ReactElement {
  const { node, row, manager } = props;
  const { locale } = useLocale();
  const cellProps = propsOf<CellProps>(node);
  const rowProps = propsOf<RowProps>(row);
  const handle = useRef<DirectHandle | null>(null);
  const own = rowProps.onAction;
  const collection = props.onAction;
  const item = useSelectableItem({
    selectionManager: manager,
    key: node.key,
    selectionKey: row.key,
    isTabStop: props.isTabStop,
    onAction:
      own === undefined && collection === undefined
        ? undefined
        : () => {
            own?.();
            collection?.(row.key);
          },
    // Focus already inside the cell (a button) stays where it is.
    focus: () => {
      if (!isWithin(getFocused(), handle.current)) handle.current?.focus();
    },
    ref: handle,
  });
  const selection = isSelectionCell(node);
  const values: CellRenderProps = {
    isPressed: item.isPressed,
    isFocused: item.isFocused,
    isFocusVisible: item.isFocusVisible,
    isSelected: item.isSelected,
    isDisabled: item.isDisabled,
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(cellProps),
    className: cellProps.className,
    style: cellProps.style,
    values,
    defaultClassName: selection ? SELECTION_CELL_CLASS_NAME : CELL_CLASS_NAME,
  });
  const inner = useRenderProps({ children: cellProps.children, values });
  const { className, style, children: _children, ...data } = resolved;
  const contexts = [
    provide(CheckboxContext, {
      slots: {
        [DEFAULT_SLOT]: {},
        selection: {
          isSelected: item.isSelected,
          isDisabled: item.isDisabled || !item.allowsSelection,
          excludeFromTabOrder: true,
          "aria-label": `${tableString(locale, "select")} ${props.rowText}`.trim(),
          onChange: () => manager.toggleSelection(row.key),
        },
      },
    }),
    // A button in a cell is as tall as the cell's text (one row); the cell centres it.
    provide(ButtonContext, {
      slots: {
        [DEFAULT_SLOT]: { size: "sm" },
        ...(props.drag === undefined
          ? {}
          : { drag: { ...props.drag, variant: "quiet", size: "sm", excludeFromTabOrder: true } }),
      },
    }),
  ];
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.itemProps,
      ...data,
      "aria-label": cellProps["aria-label"],
      className,
      style: { ...style, ...spanStyle(props.sizings, node) },
      // Focus inside the cell (a click on its button) makes it the table's focused cell.
      onFocusWithin: () => {
        if (manager.focusedKey !== node.key) manager.setFocusedKey(node.key);
      },
      role: "gridcell",
      ref: item.ref,
    }),
    createElement(
      Provider,
      { values: contexts },
      selection ? createElement(Checkbox, { slot: "selection" }) : content(inner.children),
    ),
  );
}

export interface RowViewProps {
  node: Node<unknown>;
  manager: CollectionSelectionManager;
  /** What a row reads from the manager besides its node; an unchanged signature skips the render. */
  signature: string;
  /** The key of the focused cell or row, when it is in this row. */
  focusedKey: Key | null;
  /** The row or cell Tab reaches, when it is in this row. */
  tabStopKey: Key | null;
  rowText: string;
  sizings: readonly Sizing[];
  onAction: ((key: Key) => void) | undefined;
  rowRef: Ref<DirectHandle>;
  /** Rows of a windowed row; null in a table that renders every row. */
  height: number | null;
  dnd: CollectionDnd | undefined;
}

/**
 * One body row: a focus stop and a grid of cells. Memoised: a keypress changes the signature of
 * the rows whose focus or selection changed, so only those render.
 */
export const TableRow = memo(function TableRow(props: RowViewProps): ReactElement {
  const { node, manager, dnd } = props;
  const { direction } = useLocale();
  const rowProps = propsOf<RowProps>(node);
  const item = useListItem({
    manager,
    node,
    props: rowProps,
    isTabStop: props.tabStopKey === node.key,
    onAction: props.onAction,
    ref: props.rowRef,
    defaultClassName: mirrorRow(ROW_CLASS_NAME, direction),
    dnd:
      dnd?.enabled === true
        ? {
            hostProps: dnd.itemProps(node.key),
            isDragging: dnd.isDragging(node.key),
            isDropTarget: dnd.isDropOn(node.key),
          }
        : undefined,
  });
  const { children: _children, className, style, ...data } = item.resolved;
  return createElement(
    "div",
    toIntrinsicProps({
      ...item.hostProps,
      ...data,
      "aria-label": rowProps["aria-label"],
      "aria-selected": manager.selectionMode === "none" ? undefined : item.values.isSelected,
      className,
      style:
        props.height === null
          ? style
          : { ...style, ...cellHeight(props.height), borderBottomWidth: "0px", minHeight: "0px" },
      role: "row",
      ref: item.ref,
    }),
    ...[...node.childNodes].map((cell) =>
      createElement(TableCell, {
        key: cell.key,
        node: cell,
        row: node,
        rowText: props.rowText,
        manager,
        isTabStop: props.tabStopKey === cell.key,
        sizings: props.sizings,
        onAction: props.onAction,
        drag: dnd?.enabled === true ? dnd.dragButtonProps(node.key) : undefined,
      }),
    ),
  );
});

interface HeaderCellProps {
  node: Node<unknown>;
  manager: CollectionSelectionManager;
  isTabStop: boolean;
  sizings: readonly Sizing[];
  sortDescriptor: SortDescriptor | null;
  sort: (column: Key) => void;
}

/** A header cell: a focus stop that sorts its column; a group title or a gap is plain. */
function HeaderCell(props: HeaderCellProps): ReactElement {
  const { node, manager } = props;
  const { locale } = useLocale();
  const columnProps = propsOf<ColumnProps>(node);
  const selection = isSelectionCell(node);
  const isLeaf = node.type === "column" && !node.hasChildNodes;
  const allowsSorting = !selection && columnProps.allowsSorting === true;
  const direction =
    props.sortDescriptor?.column === node.key ? props.sortDescriptor.direction : undefined;
  const select = selection && manager.selectionMode === "multiple";
  const focusable = useFocusable({
    isDisabled: !isLeaf,
    excludeFromTabOrder: !props.isTabStop,
    onFocus: () => manager.setFocusedKey(node.key),
  });
  const { hoverProps, isHovered } = useHover({ isDisabled: !allowsSorting });
  const { pressProps, isPressed } = usePress({
    isDisabled: !allowsSorting && !select,
    onPressStart: (event) => {
      if (event.pointerType !== "keyboard") manager.setFocusedKey(node.key);
    },
    onPress: () => {
      if (select) manager.toggleSelectAll();
      else props.sort(node.key);
    },
  });
  const isFocusedKey = manager.focusedKey === node.key;
  const { isFocused } = focusable;
  const { handle } = focusable;
  // A pointer press already focused the header natively; a second focus() mid-press drops its release.
  const focusHeader = useEffectEvent(() => {
    if (!isFocused) handle.current?.focus();
  });
  // Focus moves when the key or the table's focus changes, never because the row re-rendered.
  useEffect(() => {
    if (isLeaf && isFocusedKey && manager.isFocused) focusHeader();
  }, [isLeaf, isFocusedKey, manager.isFocused]);
  const values: ColumnRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible: focusable.isFocusVisible,
    allowsSorting,
    sortDirection: direction,
  };
  const resolved = useRenderProps({
    ...forwardedAttributes(columnProps),
    className: columnProps.className,
    style: columnProps.style,
    children: node.rendered,
    values,
    defaultClassName: selection ? "flex flex-row items-center pl-2 pr-1" : COLUMN_CLASS_NAME,
  });
  const { className, style, children, ...data } = resolved;
  // A sorted text header shows its direction; a render-function header draws its own from `sortDirection`.
  const marked =
    direction !== undefined &&
    typeof columnProps.children !== "function" &&
    typeof children === "string"
      ? createElement(
          "div",
          { className: "flex flex-row gap-1" },
          createElement("span", null, children),
          createElement("span", { "aria-hidden": true }, direction === "ascending" ? "▲" : "▼"),
        )
      : children;
  const contexts = [
    provide(CheckboxContext, {
      slots: {
        [DEFAULT_SLOT]: {},
        selection: {
          isSelected: manager.isSelectAll,
          isIndeterminate: !manager.isSelectAll && manager.selectedKeys.size > 0,
          excludeFromTabOrder: true,
          "aria-label": tableString(locale, "selectAll"),
          onChange: () => manager.toggleSelectAll(),
        },
      },
    }),
  ];
  return createElement(
    "div",
    toIntrinsicProps({
      ...(isLeaf ? { ...focusable.focusableProps, ...pressProps, ...hoverProps } : {}),
      ...data,
      "aria-label": columnProps["aria-label"],
      "aria-sort": allowsSorting ? (direction ?? "none") : undefined,
      className,
      style: { ...style, ...spanStyle(props.sizings, node) },
      role: node.type === "placeholder" ? undefined : "columnheader",
      ref: focusable.ref,
    }),
    createElement(
      Provider,
      { values: contexts },
      select ? createElement(Checkbox, { slot: "selection" }) : content(marked),
    ),
  );
}

export interface HeaderRowProps extends Omit<HeaderCellProps, "node" | "isTabStop"> {
  node: Node<unknown>;
  tabStopKey: Key | null;
  /** Rows of a windowed header row; null in a table that renders every row. */
  height: number | null;
  /** Rows the header rows above take: where this one sticks. */
  top: number;
}

/** One row of column headers; it stays at the top of a scrolling table. */
export function HeaderRow(props: HeaderRowProps): ReactElement {
  const { direction } = useLocale();
  const { node, height, top, tabStopKey, ...rest } = props;
  return createElement(
    "div",
    toIntrinsicProps({
      role: "row",
      className: mirrorRow(TABLE_HEADER_CLASS_NAME, direction),
      style: {
        position: "sticky",
        top: `${String(top)}ch`,
        zIndex: 1,
        // The windowed layout gives the header exactly its rows; a border would take one of them.
        ...(height === null
          ? {}
          : { ...cellHeight(height), borderBottomWidth: "0px", minHeight: "0px" }),
      },
    }),
    ...[...node.childNodes].map((cell) =>
      createElement(HeaderCell, {
        key: cell.key,
        node: cell,
        isTabStop: tabStopKey === cell.key,
        ...rest,
      }),
    ),
  );
}
