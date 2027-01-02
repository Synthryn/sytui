import { useAscii, useDrawing, usePixelLayout } from "../../react/root-context.ts";
import { cn } from "../../jsx/class-names.ts";
import * as React from "react";
import {
  createElement,
  memo,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { Key, Node, SortDescriptor } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { focusFirst, getFocused } from "../../direct-focus.ts";
import { CONTENT_OUT_OF_TAB_ORDER } from "../../direct-interaction-props.ts";
import { ButtonContext } from "../button/button.ts";
import { Checkbox, CheckboxContext } from "../checkbox/checkbox.ts";
import { useSelectableItem, type CollectionSelectionManager } from "../shared/collections/index.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import type { CollectionDnd } from "../shared/dnd/index.ts";
import { content, isWithin, propsOf, useListItem } from "../shared/list-collection.ts";
import { usePress } from "../shared/press.ts";
import { useHandleRef, useMergedRefs } from "../shared/utils.ts";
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
import {
  ColumnResizeContext,
  columnResize,
  besideResizers,
  headerResizing,
  type ColumnLimits,
} from "./column-resizer.ts";
import { ROW_CLASS_NAME, type RowProps } from "./row.ts";
import { useRowClassName } from "../shared/lost-fills.ts";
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
  size: TableSize;
}

/** A box is as high as its row: in a small table one smaller, or the boxes of two rows touch. */
const SMALL_SELECTION_CLASS_NAME = "pixel:*:scale-75 pixel:**:rounded-sm";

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
      if (cell === null || isWithin(getFocused(cell), cell)) return;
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
    defaultClassName: selection
      ? cn(SELECTION_CELL_CLASS_NAME, props.size === "small" && SMALL_SELECTION_CLASS_NAME)
      : CELL_CLASS_NAME,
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
          "aria-label": `${tableString(locale, "select")} ${props.rowText}`.trim(),
          onChange: () => manager.toggleSelection(row.key),
        },
      },
    }),
    // A button in a cell is as tall as the cell's text (one row); the cell centres it.
    provide(ButtonContext, {
      slots: {
        [DEFAULT_SLOT]: { size: "small" },
        ...(props.drag === undefined
          ? {}
          : { drag: { ...props.drag, variant: "quiet", size: "small", className: "self-center" } }),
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
      // The table is one Tab stop: a cell's controls are reached with the arrow keys.
      [CONTENT_OUT_OF_TAB_ORDER]: true,
    }),
    createElement(
      Provider,
      { values: contexts },
      selection ? createElement(Checkbox, { slot: "selection" }) : content(inner.children),
    ),
  );
}

/**
 * What a table's size changes of its rows; the header keeps its line. A small row is one row of
 * cells high. On the pixel route a square box against the table's border takes in the border's own
 * cell, which would make the last row twice as high as the others: rounded rows keep to their own.
 */
const ROW_SIZE: Readonly<Record<TableSize, string>> = {
  small: "border-b-0 pixel:rounded-md",
  default: "",
  large: "py-4",
};

/**
 * On the pixel route a row's line is drawn at the foot of its own row of cells, not through the
 * middle of it: the content moves half a row down to stand in the middle between two lines. The
 * last row's lower line is the table's own border, which takes a row of its own, so it has none.
 * The terminal's own text stays on its row, so nothing moves around it.
 */
const ROW_CENTRED = "pixel:*:translate-y-[0.5lh]";

/** A utility, under no variant, that sets the width of the bottom line or hides it. */
const BOTTOM_LINE = /(?<!\S)border(?:-[by])?(?:-(\d+|none|transparent))?(?!\S)/g;

/** Whether the merged classes of a row draw its bottom line: the last word on it counts, as `cn` has it. */
function drawsBottomLine(className: string): boolean {
  let draws = false;
  for (const [, value] of className.matchAll(BOTTOM_LINE)) {
    draws = value !== "0" && value !== "none" && value !== "transparent";
  }
  return draws;
}

/**
 * With `layout: "pixels"` a line is one pixel wide and takes no row of its own: the half row that
 * the cell grid leaves on each side of a row's text is padding here.
 */
const ROW_PADDED = "py-2";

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
  const rowProps = propsOf<RowProps>(node);
  const drawing = useDrawing();
  const pixelLayout = usePixelLayout();
  // A row of a table that renders every row, at a size with lines, keeps its text clear of them.
  const lined = props.height === null && props.size !== "small";
  const defaultClassName = useRowClassName(
    cn(
      ROW_CLASS_NAME,
      ROW_SIZE[props.size],
      lined && pixelLayout && props.size === "default" && ROW_PADDED,
    ),
  );
  const item = useListItem({
    manager,
    node,
    props: rowProps,
    isTabStop: props.tabStopKey === node.key,
    onAction: props.onAction,
    ref: props.rowRef,
    defaultClassName,
    dnd:
      dnd?.enabled === true
        ? {
            hostProps: dnd.itemProps(node.key),
            isDragging: dnd.isDragging(node.key),
            isDropTarget: dnd.isDropOn(node.key),
          }
        : undefined,
  });
  const { children: _children, className: resolved = "", style, ...data } = item.resolved;
  // Only a row that draws its line moves half a row away from it: without one, the hover and
  // selection band would stand above the text. The row's own classes still win.
  const className =
    lined && !pixelLayout && drawing !== "mixed" && drawsBottomLine(resolved)
      ? cn(ROW_CENTRED, resolved)
      : resolved;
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
        size: props.size,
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
  widthOf: (column: Key) => number | undefined;
  resize: (column: Key, cells: number, limits: ColumnLimits) => void;
  /** The header row, which percentage width limits are shares of. */
  row: { readonly current: DirectHandle | null };
  size: TableSize;
}

const SORT_ARROWS = { ascending: "▲", descending: "▼" } as const;
const ASCII_SORT_ARROWS = { ascending: "^", descending: "v" } as const;

/** A sorted text header shows its direction; a render-function header draws its own from `sortDirection`. */
function sortMarked(
  text: ReactNode,
  direction: keyof typeof SORT_ARROWS | undefined,
  arrows: typeof SORT_ARROWS | typeof ASCII_SORT_ARROWS,
): ReactNode {
  if (direction === undefined || typeof text !== "string") return text;
  return createElement(
    "div",
    { className: "flex flex-row gap-1" },
    createElement("span", null, text),
    createElement("span", { "aria-hidden": true }, arrows[direction]),
  );
}

function HeaderCell(props: HeaderCellProps): ReactElement {
  const { node, manager } = props;
  const { locale, direction: writing } = useLocale();
  const sortArrows = useAscii() ? ASCII_SORT_ARROWS : SORT_ARROWS;
  const columnProps = propsOf<ColumnProps>(node);
  const selection = isSelectionCell(node);
  const isLeaf = node.type === "column" && !node.hasChildNodes;
  const allowsSorting = !selection && columnProps.allowsSorting === true;
  const direction =
    props.sortDescriptor?.column === node.key ? props.sortDescriptor.direction : undefined;
  const select = selection && manager.selectionMode === "multiple";
  const column = columnResize({
    label: node.textValue,
    handle: () => focusable.handle.current,
    row: props.row,
    fixed: columnProps.width !== undefined,
    asked: () => props.widthOf(node.key),
    min: columnProps.minWidth,
    max: columnProps.maxWidth,
    resize: (cells, limits) => props.resize(node.key, cells, limits),
    rtl: writing === "rtl",
    following: props.sizings.slice(columnStart(node) + columnSpan(node)),
  });
  // A header with a `ColumnResizer` beside its text.
  const { resizers, label, onKeyDown } = headerResizing(
    typeof columnProps.children === "function" ? null : columnProps.children,
    column,
    writing,
  );
  const focusable = useFocusable({
    isDisabled: !isLeaf,
    excludeFromTabOrder: !props.isTabStop,
    onFocus: () => manager.setFocusedKey(node.key),
    onKeyDown,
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
    defaultClassName: selection
      ? cn(SELECTION_CELL_CLASS_NAME, props.size === "small" && SMALL_SELECTION_CLASS_NAME)
      : COLUMN_CLASS_NAME,
  });
  const { className, style, children, ...data } = resolved;
  // With a resizer beside them, the other children are drawn without it; plain words stay one text.
  const words = label.every((part) => typeof part === "string" || typeof part === "number");
  const text = resizers.length === 0 ? children : words ? label.join("") : label;
  const marked = sortMarked(
    text,
    typeof columnProps.children === "function" ? undefined : direction,
    sortArrows,
  );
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
      select
        ? createElement(Checkbox, { slot: "selection" })
        : besideResizers(resizers, content(marked)),
      resizers.length === 0
        ? null
        : createElement(ColumnResizeContext, { value: column }, ...resizers),
    ),
  );
}

export interface HeaderRowProps extends Omit<HeaderCellProps, "node" | "isTabStop" | "row"> {
  className: string | undefined;
  size: TableSize;
  node: Node<unknown>;
  tabStopKey: Key | null;
  /** Rows of a windowed header row; null in a table that renders every row. */
  height: number | null;
  /** Rows the header rows above take: where this one sticks. */
  top: number;
  /** Rows pass under the header: the table scrolls, by its windowing or by its own classes. */
  isOverRows: boolean;
  /** Holds the mounted header row, as the body rows are held. */
  rowRef: Ref<DirectHandle>;
}

export function HeaderRow(props: HeaderRowProps): ReactElement {
  const { node, height, top, tabStopKey, className, size, isOverRows, rowRef, ...rest } = props;
  const handle = useHandleRef();
  const ref = useMergedRefs<DirectHandle>(handle, rowRef);
  const pixelLayout = usePixelLayout();
  return createElement(
    "div",
    toIntrinsicProps({
      ref,
      role: "row",
      // Only a header that rows scroll under needs a fill: elsewhere the table shows what it lies on.
      className: cn(
        TABLE_HEADER_CLASS_NAME,
        size === "large" && "py-4",
        isOverRows && "bg-background",
        pixelLayout && height === null && size !== "large" && ROW_PADDED,
        className,
      ),
      style: {
        position: "sticky",
        top: `${String(top)}lh`,
        zIndex: 1,
        // The windowed layout gives the header exactly its rows; a header of one row has none for a line.
        ...(height === null
          ? {}
          : {
              ...cellHeight(height),
              ...(height === 1 ? { borderBottomWidth: "0px" } : {}),
              minHeight: "0px",
            }),
      },
    }),
    ...[...node.childNodes].map((cell, index) =>
      createElement(HeaderCell, {
        // The columns beside a group have placeholders above them, which share one key.
        key: cell.type === "placeholder" ? `${String(cell.key)}:${String(index)}` : cell.key,
        node: cell,
        isTabStop: tabStopKey === cell.key,
        row: handle,
        size,
        ...rest,
      }),
    ),
  );
}
