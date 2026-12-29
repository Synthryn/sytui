import { useAsciiOnly } from "../../react/root-context.ts";
import { cn } from "../../jsx/class-names.ts";
import * as React from "react";
import {
  createElement,
  memo,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactElement,
  type Ref,
} from "react";
import type { Key, Node, SortDescriptor } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { focusFirst, getFocused } from "../../direct-focus.ts";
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
import type { KeyboardEvent } from "../shared/events.ts";
import { defineStrings } from "../shared/strings.ts";
import { cellHeight } from "../shared/virtualizer/index.ts";
import {
  CELL_CLASS_NAME,
  SELECTION_CELL_CLASS_NAME,
  type CellProps,
  type CellRenderProps,
} from "./cell.ts";
import { COLUMN_CLASS_NAME, type ColumnProps, type ColumnRenderProps } from "./column.ts";
import { ColumnResizeContext, ColumnResizer, type ColumnResize } from "./column-resizer.ts";
import { ROW_CLASS_NAME, type RowProps } from "./row.ts";
import type { TableSize } from "./table.ts";
import { TABLE_HEADER_CLASS_NAME } from "./table-header.ts";
import { cellStyle, columnSpan, columnStart, type Sizing } from "./table-collection.ts";

const tableString = defineStrings("table", {
  en: { select: "Select", selectAll: "Select all" },
  de: { select: "Auswählen", selectAll: "Alle auswählen" },
  ja: { select: "選択", selectAll: "すべて選択" },
  he: { select: "בחר", selectAll: "בחר הכול" },
});

function isSelectionCell(node: Node<unknown>): boolean {
  return propsOf<{ isSelectionCell?: boolean }>(node).isSelectionCell === true;
}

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
  drag: Record<string, unknown> | undefined;
}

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
    // A cell with a control hands focus to it; focus already inside stays where it is.
    focus: () => {
      const cell = handle.current;
      if (cell === null || isWithin(getFocused(), cell)) return;
      if (focusFirst(cell, { accept: (other) => other !== cell }) === null) cell.focus();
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
        // The table is one Tab stop: a cell's controls are reached with the arrow keys.
        [DEFAULT_SLOT]: { size: "small", excludeFromTabOrder: true },
        ...(props.drag === undefined
          ? {}
          : {
              drag: { ...props.drag, variant: "quiet", size: "small", excludeFromTabOrder: true },
            }),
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

/** What a table's size changes of its rows; the header keeps its line. */
const ROW_SIZE: Readonly<Record<TableSize, string>> = {
  small: "border-b-0",
  default: "",
  large: "py-4",
};

export interface RowViewProps {
  size: TableSize;
  node: Node<unknown>;
  manager: CollectionSelectionManager;
  /** What a row reads from the manager besides its node; an unchanged signature skips the render. */
  signature: string;
  focusedKey: Key | null;
  tabStopKey: Key | null;
  rowText: string;
  sizings: readonly Sizing[];
  onAction: ((key: Key) => void) | undefined;
  rowRef: Ref<DirectHandle>;
  /** Rows of a windowed row; null in a table that renders every row. */
  height: number | null;
  dnd: CollectionDnd | undefined;
}

/** Memoised: only rows whose signature changed render on a keypress. */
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
    defaultClassName: cn(mirrorRow(ROW_CLASS_NAME, direction), ROW_SIZE[props.size]),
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
      "aria-label": rowProps["aria-label"] ?? (props.rowText || undefined),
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
  resize: (column: Key, cells: number, min: unknown, max: unknown) => void;
}

const SORT_ARROWS = { ascending: "▲", descending: "▼" } as const;
const ASCII_SORT_ARROWS = { ascending: "^", descending: "v" } as const;

const RESIZE_STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

function HeaderCell(props: HeaderCellProps): ReactElement {
  const { node, manager } = props;
  const { locale, direction: writing } = useLocale();
  const sortArrows = useAsciiOnly() ? ASCII_SORT_ARROWS : SORT_ARROWS;
  const columnProps = propsOf<ColumnProps>(node);
  const selection = isSelectionCell(node);
  const isLeaf = node.type === "column" && !node.hasChildNodes;
  const allowsSorting = !selection && columnProps.allowsSorting === true;
  const direction =
    props.sortDescriptor?.column === node.key ? props.sortDescriptor.direction : undefined;
  const select = selection && manager.selectionMode === "multiple";
  // A header with a `ColumnResizer` beside its text.
  const parts = React.Children.toArray(
    typeof columnProps.children === "function" ? [] : columnProps.children,
  );
  const resizers = parts.filter(
    (part) => React.isValidElement(part) && part.type === ColumnResizer,
  );
  const column: ColumnResize = {
    label: node.textValue,
    width: () => focusable.handle.current?.getRect()?.width ?? null,
    resize: (cells) => {
      props.resize(node.key, cells, columnProps.minWidth, columnProps.maxWidth);
    },
  };
  const focusable = useFocusable({
    isDisabled: !isLeaf,
    excludeFromTabOrder: !props.isTabStop,
    onFocus: () => manager.setFocusedKey(node.key),
    onKeyDown: (event: KeyboardEvent) => {
      const step = RESIZE_STEPS[event.key];
      const width = column.width();
      if (step === undefined || resizers.length === 0 || width === null) {
        event.continuePropagation();
        return;
      }
      if (!event.modifiers.includes("shift")) {
        event.continuePropagation();
        return;
      }
      event.preventDefault();
      column.resize(width + (writing === "rtl" ? -step : step));
    },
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
  const focusHeader = React.useEffectEvent(() => {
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
    defaultClassName: selection ? SELECTION_CELL_CLASS_NAME : COLUMN_CLASS_NAME,
  });
  const { className, style, children, ...data } = resolved;
  // A sorted text header shows its direction; a render-function header draws its own from `sortDirection`.
  const text = resizers.length > 0 ? node.textValue : children;
  const marked =
    direction !== undefined &&
    typeof columnProps.children !== "function" &&
    typeof text === "string"
      ? createElement(
          "div",
          { className: "flex flex-row gap-1" },
          createElement("span", null, text),
          createElement("span", { "aria-hidden": true }, sortArrows[direction]),
        )
      : text;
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
      resizers.length === 0
        ? null
        : createElement(ColumnResizeContext, { value: column }, ...resizers),
    ),
  );
}

export interface HeaderRowProps extends Omit<HeaderCellProps, "node" | "isTabStop"> {
  className: string | undefined;
  size: TableSize;
  node: Node<unknown>;
  tabStopKey: Key | null;
  /** Rows of a windowed header row; null in a table that renders every row. */
  height: number | null;
  /** Rows the header rows above take: where this one sticks. */
  top: number;
}

export function HeaderRow(props: HeaderRowProps): ReactElement {
  const { direction } = useLocale();
  const { node, height, top, tabStopKey, className, size, ...rest } = props;
  return createElement(
    "div",
    toIntrinsicProps({
      role: "row",
      // A windowed header stays over rows that scroll under it, so only it needs a fill: elsewhere the
      // table shows what it lies on.
      className: cn(
        mirrorRow(TABLE_HEADER_CLASS_NAME, direction),
        size === "large" && "py-4",
        height !== null && "bg-background",
        className,
      ),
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
