import type { ControllerDispatch, ControllerItem, ControllerSnapshot } from "./shared.ts";

export type TableSelectionMode = "single" | "multiple";

interface TableSelectionStateBase {
  readonly activeId?: string | null;
  readonly selectedId?: string | null;
  readonly selectedIds?: readonly string[];
  readonly selectedRowIds?: readonly string[];
  readonly selectionAnchorId?: string | null;
}

interface TableSelectionSnapshotBase extends ControllerSnapshot {
  readonly kind: "selection";
  readonly items: readonly ControllerItem[];
  readonly activeIndex: number;
  readonly selectedIndices: readonly number[];
  readonly activeId: string | null;
  readonly focusedId: string | null;
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly selectedRowIds: readonly string[];
  readonly selectionMode: TableSelectionMode;
  readonly selectionAnchorId: string | null;
  readonly loop: boolean;
  readonly controlled: boolean;
}

/** The table cursor and selection target. `none` keeps focus without selection. */
export type TableCursorType = "cell" | "row" | "column" | "none";

/** A stable table column identity used by the headless table controller. */
export interface TableColumnItem {
  readonly id: string;
  readonly label?: string;
  readonly disabled?: boolean;
}

/** Optional-label row input accepted by table callers that already have row IDs. */
export interface TableRowItem {
  readonly id: string;
  readonly label?: string;
  readonly cells?: readonly unknown[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
}

/** A stable logical cell address; it never contains a scene or node ID. */
export interface TableCellAddress {
  readonly rowId: string;
  readonly columnId: string;
}

export interface TableViewport {
  readonly rowOffset: number;
  readonly columnOffset: number;
  readonly rowCount: number;
  readonly columnCount: number;
}

export interface TableViewportInput {
  readonly rowOffset?: number;
  readonly columnOffset?: number;
  readonly rowCount?: number;
  readonly columnCount?: number;
  readonly offsetRow?: number;
  readonly offsetColumn?: number;
  readonly height?: number;
  readonly width?: number;
}

export interface TableSelectionState extends TableSelectionStateBase {
  readonly activeCell?: TableCellAddress | null;
  readonly focusedCell?: TableCellAddress | null;
  readonly activeRowId?: string | null;
  readonly activeColumnId?: string | null;
  readonly selectedCells?: readonly TableCellAddress[];
  readonly selectedCell?: TableCellAddress | null;
  readonly selectedColumnIds?: readonly string[];
  readonly selectedColumns?: readonly string[];
  readonly selectionAnchorCell?: TableCellAddress | null;
  readonly selectionAnchorColumnId?: string | null;
  readonly viewport?: TableViewportInput;
}

/** Table-specific options. `items` remains the row authority for compatibility. */
export interface TableControllerOptions extends TableSelectionState {
  readonly items?: readonly ControllerItem[];
  readonly rows?: readonly (ControllerItem | TableRowItem | string)[];
  readonly columns?: readonly (TableColumnItem | string)[];
  readonly selectedIndex?: number;
  readonly selectionMode?: TableSelectionMode | TableCursorType;
  readonly mode?: TableSelectionMode | TableCursorType;
  readonly rowSelectionMode?: TableSelectionMode;
  readonly loop?: boolean;
  readonly controlled?: boolean;
  readonly cursorType?: TableCursorType;
  readonly selectionTarget?: TableCursorType;
  readonly selection?: TableCursorType;
  readonly selectionType?: TableCursorType;
  readonly tableSelectionMode?: TableCursorType;
}

export interface TableSnapshot extends TableSelectionSnapshotBase {
  readonly columns: readonly TableColumnItem[];
  readonly cursorType: TableCursorType;
  readonly selectionTarget: TableCursorType;
  readonly activeCell: TableCellAddress | null;
  readonly focusedCell: TableCellAddress | null;
  readonly activeColumnId: string | null;
  readonly activeColumnIndex: number;
  readonly selectedColumnIds: readonly string[];
  readonly selectedColumnIndices: readonly number[];
  readonly selectedCells: readonly TableCellAddress[];
  readonly selectedCellIds: readonly string[];
  readonly selectionAnchorCell: TableCellAddress | null;
  readonly selectionAnchorColumnId: string | null;
  readonly viewport: TableViewport;
  readonly visibleRowIndices: readonly number[];
  readonly visibleColumnIndices: readonly number[];
}

export interface TableEvent {
  readonly kind: "focus" | "select" | "toggle" | "range" | "clear" | "activate";
  readonly itemId: string | null;
  readonly selectedIds: readonly string[];
  readonly anchorId: string | null;
  readonly target: TableCursorType;
  readonly rowId: string | null;
  readonly columnId: string | null;
  readonly cell: TableCellAddress | null;
}

export interface TableDispatch extends ControllerDispatch<TableSnapshot> {
  readonly event?: TableEvent;
}

export interface TableSelectOptions {
  readonly toggle?: boolean;
  readonly extend?: boolean;
}

export type TableTarget = Readonly<{
  readonly rowIndex?: number;
  readonly columnIndex?: number;
}>;

export type TableOperation =
  | Readonly<{
      readonly kind: "move";
      readonly rowDelta: number;
      readonly columnDelta: number;
      readonly extend: boolean;
      readonly wrap: boolean;
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "edge";
      readonly axis: "row" | "column" | "both";
      readonly end: "first" | "last";
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "select";
      readonly target: TableTarget;
      readonly targetType?: TableCursorType;
      readonly toggle: boolean;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "activate";
      readonly target: TableTarget;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "select-all"; readonly commandId: string }>
  | Readonly<{ readonly kind: "clear"; readonly commandId: string }>
  | Readonly<{
      readonly kind: "scroll";
      readonly rowDelta: number;
      readonly columnDelta: number;
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "scroll-to";
      readonly rowOffset: number;
      readonly columnOffset: number;
      readonly commandId: string;
    }>;

export type TableSelectionAction = TableSelectOptions | boolean | undefined;
