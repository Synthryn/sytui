import {
  ControllerInputError,
  isFiniteInteger,
  success,
  type ControllerItem,
  type ControllerResult,
  validateItems,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";
import {
  type SelectionControllerOptions,
  type SelectionMode,
  type SelectionSnapshot,
} from "./selection.ts";
import { normalizeSelectedIds } from "./selection-model.ts";
import type {
  TableCellAddress,
  TableColumnItem,
  TableControllerOptions,
  TableCursorType,
  TableRowItem,
  TableSnapshot,
  TableViewport,
  TableViewportInput,
} from "./table-types.ts";

export function tableSelectionOptions(options: TableControllerOptions): SelectionControllerOptions {
  if (options === null || typeof options !== "object") {
    throw new ControllerInputError("table options must be an object");
  }
  if (options.items !== undefined && options.rows !== undefined) {
    throw new ControllerInputError("table items cannot be combined with rows");
  }
  const items = normalizeTableRows(options.items ?? options.rows ?? []);
  const selectionMode = rowSelectionMode(options);
  const cursorType = tableCursorType(options);
  const selectedCells = initialOptionCells(options);
  const selectedIds =
    cursorType === "none"
      ? []
      : (options.selectedIds ??
        options.selectedRowIds ??
        (selectedCells === undefined ? undefined : rowIds(selectedCells)));
  const activeId =
    options.activeCell !== undefined
      ? (options.activeCell?.rowId ?? null)
      : options.focusedCell !== undefined
        ? (options.focusedCell?.rowId ?? null)
        : (options.activeId ?? options.activeRowId);
  const anchorId =
    options.selectionAnchorCell !== undefined
      ? (options.selectionAnchorCell?.rowId ?? null)
      : options.selectionAnchorId;
  return {
    items,
    ...(activeId === undefined ? {} : { activeId }),
    ...(options.selectedId === undefined ? {} : { selectedId: options.selectedId }),
    ...(selectedIds === undefined ? {} : { selectedIds }),
    ...(options.selectedIndex === undefined ? {} : { selectedIndex: options.selectedIndex }),
    ...(anchorId === undefined ? {} : { selectionAnchorId: anchorId }),
    selectionMode,
    ...(options.loop === undefined ? {} : { loop: options.loop }),
    ...(options.controlled === undefined ? {} : { controlled: options.controlled }),
  };
}

export function normalizeTableRows(
  rows: readonly (ControllerItem | TableRowItem | string)[],
): readonly ControllerItem[] {
  if (!Array.isArray(rows)) throw new ControllerInputError("table rows must be an array");
  const items = rows.map((row) => normalizeTableRow(row));
  return validateItems(items);
}

function normalizeTableRow(row: unknown): ControllerItem {
  if (typeof row === "string") return { id: row, label: row };
  if (!isRecord(row)) throw new ControllerInputError("table rows must contain bounded identities");
  const id = row.id;
  const label = row.label;
  const disabled = row.disabled;
  const selected = row.selected;
  if (
    typeof id !== "string" ||
    (typeof label !== "undefined" && typeof label !== "string") ||
    (typeof disabled !== "undefined" && typeof disabled !== "boolean") ||
    (typeof selected !== "undefined" && typeof selected !== "boolean")
  ) {
    throw new ControllerInputError("table rows must contain bounded identities");
  }
  return {
    id,
    label: label ?? id,
    ...(disabled === undefined ? {} : { disabled }),
    ...(selected === undefined ? {} : { selected }),
  };
}

function rowSelectionMode(options: TableControllerOptions): SelectionMode {
  if (options.rowSelectionMode !== undefined) return options.rowSelectionMode;
  const requested = options.selectionMode ?? options.mode;
  return requested === "single" || requested === "multiple" ? requested : "single";
}

function initialOptionCells(
  options: TableControllerOptions,
): readonly TableCellAddress[] | undefined {
  if (options.selectedCells !== undefined) return options.selectedCells;
  if (options.selectedCell === undefined) return undefined;
  return options.selectedCell === null ? Object.freeze([]) : [options.selectedCell];
}

export function normalizeTableColumns(
  columns: readonly (TableColumnItem | string)[],
): readonly TableColumnItem[] {
  if (!Array.isArray(columns) || columns.length > MAX_CONTROLLER_ITEMS)
    throw new ControllerInputError("table columns must be bounded");
  const seen = new Set<string>();
  const result: TableColumnItem[] = [];
  for (const column of columns) {
    const raw: unknown = column;
    if (typeof raw === "string") {
      if (raw.length === 0 || raw.length > 256 || seen.has(raw)) {
        throw new ControllerInputError("table columns must contain bounded unique IDs");
      }
      seen.add(raw);
      result.push(Object.freeze({ id: raw, label: raw }));
      continue;
    }
    if (!isRecord(raw)) throw new ControllerInputError("table columns must contain bounded IDs");
    const id = raw.id;
    const label = raw.label;
    const disabled = raw.disabled;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.length > 256 ||
      (label !== undefined && (typeof label !== "string" || label.length > 4_096)) ||
      (disabled !== undefined && typeof disabled !== "boolean")
    )
      throw new ControllerInputError("table columns must contain bounded IDs");
    if (seen.has(id)) throw new ControllerInputError(`duplicate table column ${id}`);
    seen.add(id);
    result.push(
      Object.freeze({
        id,
        label: label === undefined ? id : label,
        ...(disabled === true ? { disabled: true } : {}),
      }),
    );
  }
  return Object.freeze(result);
}

export function tableCursorType(options: TableControllerOptions): TableCursorType {
  const value =
    options.cursorType ??
    options.selectionTarget ??
    options.selection ??
    options.selectionType ??
    options.tableSelectionMode ??
    (isTableCursorType(options.selectionMode) ? options.selectionMode : undefined) ??
    (isTableCursorType(options.mode) ? options.mode : undefined) ??
    "row";
  if (!isTableCursorType(value))
    throw new ControllerInputError("cursorType must be cell, row, column, or none");
  return value;
}

export function isTableCursorType(value: unknown): value is TableCursorType {
  return value === "cell" || value === "row" || value === "column" || value === "none";
}

export function hasTableSelectionState(options: TableControllerOptions): boolean {
  return (
    options.selectedCells !== undefined ||
    options.selectedCell !== undefined ||
    options.selectedColumnIds !== undefined ||
    options.selectedColumns !== undefined ||
    options.selectionAnchorCell !== undefined ||
    options.selectionAnchorColumnId !== undefined ||
    options.activeCell !== undefined ||
    options.focusedCell !== undefined ||
    options.activeColumnId !== undefined
  );
}

export function initialActiveCell(
  options: TableControllerOptions,
  items: readonly ControllerItem[],
  columns: readonly TableColumnItem[],
  activeId: string | null,
): TableCellAddress | null {
  const requested = options.activeCell !== undefined ? options.activeCell : options.focusedCell;
  if (requested !== undefined) {
    return requested === null ? null : requireInitialCell(requested, items, columns);
  }
  const rowId = activeId ?? firstEnabledRowItem(items)?.id;
  const columnId = options.activeColumnId ?? firstEnabledColumnItem(columns)?.id;
  return rowId === undefined || columnId === undefined
    ? null
    : requireInitialCell({ rowId, columnId }, items, columns);
}

export function initialSelectedCells(
  options: TableControllerOptions,
  items: readonly ControllerItem[],
  columns: readonly TableColumnItem[],
  activeCell: TableCellAddress | null,
  cursorType: TableCursorType,
): readonly TableCellAddress[] {
  if (cursorType === "none") return Object.freeze([]);
  const requested =
    options.selectedCells ??
    (options.selectedCell === undefined
      ? undefined
      : options.selectedCell === null
        ? []
        : [options.selectedCell]);
  if (requested !== undefined) {
    const normalized = normalizeInitialCells(requested, items, columns);
    return rowSelectionMode(options) === "single" ? normalized.slice(0, 1) : normalized;
  }
  return cursorType === "cell" && activeCell !== null ? [activeCell] : Object.freeze([]);
}

export function initialSelectedColumns(
  options: TableControllerOptions,
  columns: readonly TableColumnItem[],
  activeCell: TableCellAddress | null,
  cursorType: TableCursorType,
): readonly string[] {
  if (cursorType === "none") return Object.freeze([]);
  const requested = options.selectedColumnIds ?? options.selectedColumns;
  if (requested !== undefined) {
    const normalized = normalizeInitialColumnIds(requested, columns);
    return rowSelectionMode(options) === "single" ? normalized.slice(0, 1) : normalized;
  }
  return cursorType === "column" && activeCell !== null ? [activeCell.columnId] : Object.freeze([]);
}

export function requireInitialCell(
  cell: TableCellAddress,
  items: readonly ControllerItem[],
  columns: readonly TableColumnItem[],
): TableCellAddress {
  if (
    !isTableCellAddress(cell) ||
    !items.some((item) => item.id === cell.rowId && item.disabled !== true) ||
    !columns.some((column) => column.id === cell.columnId && column.disabled !== true)
  )
    throw new ControllerInputError("table cell must identify enabled row and column");
  return Object.freeze({ rowId: cell.rowId, columnId: cell.columnId });
}

export function normalizeInitialCells(
  cells: readonly TableCellAddress[],
  items: readonly ControllerItem[],
  columns: readonly TableColumnItem[],
): readonly TableCellAddress[] {
  if (!Array.isArray(cells) || cells.length > MAX_CONTROLLER_ITEMS)
    throw new ControllerInputError("table selectedCells must be bounded");
  const seen = new Set<string>();
  const result: TableCellAddress[] = [];
  for (const raw of cells) {
    if (!isTableCellAddress(raw))
      throw new ControllerInputError("table selectedCells must be bounded cells");
    const cell = raw;
    const value = requireInitialCell(cell, items, columns);
    const key = cellKey(value);
    if (seen.has(key)) throw new ControllerInputError("table selectedCells must be unique");
    seen.add(key);
    result.push(value);
  }
  return Object.freeze(result);
}

export function normalizeInitialColumnIds(
  ids: readonly string[],
  columns: readonly TableColumnItem[],
): readonly string[] {
  if (!Array.isArray(ids) || ids.length > MAX_CONTROLLER_ITEMS)
    throw new ControllerInputError("table selectedColumnIds must be bounded");
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (
      typeof id !== "string" ||
      seen.has(id) ||
      !columns.some((column) => column.id === id && column.disabled !== true)
    )
      throw new ControllerInputError(
        "table selectedColumnIds must identify unique enabled columns",
      );
    seen.add(id);
    result.push(id);
  }
  return Object.freeze(result);
}

export function makeTableSnapshot(
  base: SelectionSnapshot,
  columns: readonly TableColumnItem[],
  cursorType: TableCursorType,
  activeCell: TableCellAddress | null,
  selectedColumns: readonly string[],
  selectedCells: readonly TableCellAddress[],
  anchorCell: TableCellAddress | null,
  anchorColumn: string | null,
  viewport: TableViewport,
  revision = base.revision,
): TableSnapshot {
  const normalizedSelectedColumns =
    cursorType === "none"
      ? []
      : base.selectionMode === "single"
        ? selectedColumns.slice(0, 1)
        : selectedColumns;
  const normalizedSelectedCells =
    cursorType === "none"
      ? []
      : base.selectionMode === "single"
        ? selectedCells.slice(0, 1)
        : selectedCells;
  const activeColumnIndex =
    activeCell === null ? -1 : columns.findIndex((column) => column.id === activeCell.columnId);
  const selectedColumnIndices = normalizedSelectedColumns.flatMap((id) => {
    const index = columns.findIndex((column) => column.id === id);
    return index < 0 ? [] : [index];
  });
  const cells = Object.freeze(normalizedSelectedCells.map((cell) => Object.freeze({ ...cell })));
  const selectedRows =
    cursorType === "none" ? Object.freeze([]) : Object.freeze([...base.selectedIds]);
  const selectedRowIndices = cursorType === "none" ? Object.freeze([]) : base.selectedIndices;
  return Object.freeze({
    ...base,
    revision,
    activeIndex: base.activeIndex,
    selectedIndices: selectedRowIndices,
    selectedId: selectedRows[0] ?? null,
    selectedIds: selectedRows,
    selectedRowIds: selectedRows,
    selectionAnchorId: cursorType === "none" ? null : base.selectionAnchorId,
    columns: Object.freeze(columns),
    cursorType,
    selectionTarget: cursorType,
    activeCell: activeCell === null ? null : Object.freeze({ ...activeCell }),
    focusedCell: activeCell === null ? null : Object.freeze({ ...activeCell }),
    activeColumnId: activeCell?.columnId ?? null,
    activeColumnIndex,
    selectedColumnIds: Object.freeze([...normalizedSelectedColumns]),
    selectedColumnIndices: Object.freeze(selectedColumnIndices),
    selectedCells: cells,
    selectedCellIds: Object.freeze(cells.map(cellKey)),
    selectionAnchorCell: anchorCell === null ? null : Object.freeze({ ...anchorCell }),
    selectionAnchorColumnId: anchorColumn,
    viewport: Object.freeze({ ...viewport }),
    visibleRowIndices: Object.freeze(
      range(viewport.rowOffset, viewport.rowCount, base.items.length),
    ),
    visibleColumnIndices: Object.freeze(
      range(viewport.columnOffset, viewport.columnCount, columns.length),
    ),
  });
}

export function range(offset: number, count: number, total: number): readonly number[] {
  const values: number[] = [];
  for (let index = offset; index < Math.min(total, offset + count); index += 1) values.push(index);
  return values;
}

export function normalizeTableViewport(
  input: TableViewportInput | undefined,
  rowTotal: number,
  columnTotal: number,
): TableViewport {
  const source = input ?? {};
  const rowCount = viewportSize(
    source.rowCount ?? source.height ?? Math.max(1, Math.min(24, rowTotal || 1)),
    "rowCount",
  );
  const columnCount = viewportSize(
    source.columnCount ?? source.width ?? Math.max(1, Math.min(16, columnTotal || 1)),
    "columnCount",
  );
  const rowOffset = viewportOffset(source.rowOffset ?? source.offsetRow ?? 0, "rowOffset");
  const columnOffset = viewportOffset(
    source.columnOffset ?? source.offsetColumn ?? 0,
    "columnOffset",
  );
  return Object.freeze({
    rowOffset: clampOffset(rowOffset, rowTotal, rowCount),
    columnOffset: clampOffset(columnOffset, columnTotal, columnCount),
    rowCount: Math.min(rowCount, Math.max(1, rowTotal || 1)),
    columnCount: Math.min(columnCount, Math.max(1, columnTotal || 1)),
  });
}

export function viewportSize(value: number, label: string): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_CONTROLLER_ITEMS)
    throw new ControllerInputError(`${label} must be a bounded positive integer`);
  return value;
}

export function viewportOffset(value: number, label: string): number {
  if (!isFiniteInteger(value) || value < 0 || value > MAX_CONTROLLER_ITEMS)
    throw new ControllerInputError(`${label} must be a bounded non-negative integer`);
  return value;
}

export function clampOffset(offset: number, total: number, size: number): number {
  return Math.min(Math.max(0, offset), Math.max(0, total - size));
}

export function revealTableViewport(
  viewport: TableViewport,
  cell: TableCellAddress | null,
  items: readonly ControllerItem[],
  columns: readonly TableColumnItem[],
): TableViewport {
  if (cell === null) return viewport;
  const row = items.findIndex((item) => item.id === cell.rowId);
  const column = columns.findIndex((item) => item.id === cell.columnId);
  if (row < 0 || column < 0) return viewport;
  return Object.freeze({
    ...viewport,
    rowOffset: revealOffset(row, viewport.rowOffset, viewport.rowCount, items.length),
    columnOffset: revealOffset(column, viewport.columnOffset, viewport.columnCount, columns.length),
  });
}

export function revealOffset(index: number, offset: number, size: number, total: number): number {
  if (index < offset) return index;
  return index >= offset + size ? Math.min(Math.max(0, total - size), index - size + 1) : offset;
}

export function asTableSnapshot(snapshot: SelectionSnapshot): TableSnapshot {
  const value = tableSnapshotOrUndefined(snapshot);
  if (value === undefined) throw new ControllerInputError("table snapshot is not initialized");
  return value;
}

export function tableSnapshotOrUndefined(snapshot: SelectionSnapshot): TableSnapshot | undefined {
  return isTableSnapshot(snapshot) ? snapshot : undefined;
}

function isTableSnapshot(snapshot: SelectionSnapshot): snapshot is TableSnapshot {
  return "columns" in snapshot && "cursorType" in snapshot && "activeCell" in snapshot;
}

export function tableResult(
  result: ControllerResult<SelectionSnapshot>,
): ControllerResult<TableSnapshot> {
  if (!result.ok) return result;
  return success(asTableSnapshot(result.value));
}

export function validCell(
  snapshot: TableSnapshot,
  cell: TableCellAddress,
): TableCellAddress | undefined {
  if (!isTableCellAddress(cell)) return undefined;
  return snapshot.items.some((item) => item.id === cell.rowId && item.disabled !== true) &&
    snapshot.columns.some((column) => column.id === cell.columnId && column.disabled !== true)
    ? Object.freeze({ ...cell })
    : undefined;
}

export function requireCell(
  snapshot: TableSnapshot,
  cell: TableCellAddress,
  operation: string,
): TableCellAddress {
  const value = validCell(snapshot, cell);
  if (value === undefined)
    throw new ControllerInputError(`${operation} requires an enabled table cell`);
  return value;
}

export function isTableCellAddress(value: unknown): value is TableCellAddress {
  if (!isRecord(value)) return false;
  const rowId = value.rowId;
  const columnId = value.columnId;
  return (
    typeof rowId === "string" &&
    rowId.length > 0 &&
    rowId.length <= 256 &&
    typeof columnId === "string" &&
    columnId.length > 0 &&
    columnId.length <= 256
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cellKey(cell: TableCellAddress): string {
  return JSON.stringify([cell.rowId, cell.columnId]);
}

export function sameCell(left: TableCellAddress | null, right: TableCellAddress | null): boolean {
  return left?.rowId === right?.rowId && left?.columnId === right?.columnId;
}

export function normalizeCells(
  snapshot: TableSnapshot,
  cells: readonly TableCellAddress[],
  operation: string,
): readonly TableCellAddress[] {
  if (!Array.isArray(cells) || cells.length > MAX_CONTROLLER_ITEMS)
    throw new ControllerInputError(`${operation} selectedCells must be bounded`);
  const result: TableCellAddress[] = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    if (!isTableCellAddress(cell))
      throw new ControllerInputError(`${operation} selectedCells must be bounded cells`);
    const value = requireCell(snapshot, cell, operation);
    if (seen.has(cellKey(value)))
      throw new ControllerInputError(`${operation} selectedCells must be unique`);
    seen.add(cellKey(value));
    result.push(value);
  }
  return Object.freeze(result);
}

export function normalizeColumnIds(
  columns: readonly TableColumnItem[],
  ids: readonly string[],
): readonly string[] {
  return normalizeInitialColumnIds(ids, columns);
}

export function retainCells(
  cells: readonly TableCellAddress[],
  items: readonly ControllerItem[],
  columns: readonly TableColumnItem[],
): readonly TableCellAddress[] {
  const rows = new Set(items.filter((item) => item.disabled !== true).map((item) => item.id));
  const available = new Set(
    columns.filter((column) => column.disabled !== true).map((column) => column.id),
  );
  const result: TableCellAddress[] = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    if (
      !isTableCellAddress(cell) ||
      !rows.has(cell.rowId) ||
      !available.has(cell.columnId) ||
      seen.has(cellKey(cell))
    )
      continue;
    seen.add(cellKey(cell));
    result.push(Object.freeze({ ...cell }));
  }
  return Object.freeze(result);
}

export function retainColumnIds(
  ids: readonly string[],
  columns: readonly TableColumnItem[],
): readonly string[] {
  const available = new Set(
    columns.filter((column) => column.disabled !== true).map((column) => column.id),
  );
  return Object.freeze(ids.filter((id, index) => available.has(id) && ids.indexOf(id) === index));
}

export function retainedTableCell(
  cell: TableCellAddress | null,
  activeId: string | null,
  items: readonly ControllerItem[],
  columns: readonly TableColumnItem[],
): TableCellAddress | null {
  if (
    cell !== null &&
    items.some((item) => item.id === cell.rowId && item.disabled !== true) &&
    columns.some((column) => column.id === cell.columnId && column.disabled !== true)
  )
    return Object.freeze({ ...cell });
  const row =
    items.find((item) => item.id === activeId && item.disabled !== true) ??
    firstEnabledRowItem(items);
  const column =
    cell === null
      ? undefined
      : columns.find((candidate) => candidate.id === cell.columnId && candidate.disabled !== true);
  const fallback = column ?? firstEnabledColumnItem(columns);
  return row === undefined || fallback === undefined
    ? null
    : Object.freeze({ rowId: row.id, columnId: fallback.id });
}

export function activeCellForCommit(
  candidate: TableSnapshot,
  _previous: TableSnapshot,
): TableCellAddress | null {
  if (candidate.activeCell === null || candidate.activeId === null) return null;
  const requested =
    candidate.activeCell.rowId === candidate.activeId
      ? candidate.activeCell
      : { rowId: candidate.activeId, columnId: candidate.activeCell.columnId };
  return retainedTableCell(requested, candidate.activeId, candidate.items, candidate.columns);
}

export function retainedCellAnchor(
  snapshot: Pick<TableSnapshot, "items" | "columns">,
  anchor: TableCellAddress | null,
  selected: readonly TableCellAddress[],
): TableCellAddress | null {
  const valid =
    anchor !== null &&
    isTableCellAddress(anchor) &&
    snapshot.items.some((item) => item.id === anchor.rowId && item.disabled !== true) &&
    snapshot.columns.some((column) => column.id === anchor.columnId && column.disabled !== true);
  return valid ? Object.freeze({ ...anchor }) : (selected[0] ?? null);
}

export function retainedColumnAnchor(
  snapshot: Pick<TableSnapshot, "columns">,
  anchor: string | null,
  selected: readonly string[],
): string | null {
  return anchor !== null &&
    snapshot.columns.some((column) => column.id === anchor && column.disabled !== true)
    ? anchor
    : (selected[0] ?? null);
}

export function requireColumn(
  columns: readonly TableColumnItem[],
  id: string,
  operation: string,
): TableColumnItem {
  const column = columns.find((candidate) => candidate.id === id && candidate.disabled !== true);
  if (column === undefined)
    throw new ControllerInputError(`${operation} requires an enabled column`);
  return column;
}

export function cellWithColumn(
  snapshot: TableSnapshot,
  columnId: string | null,
): TableCellAddress | null {
  if (columnId === null) return null;
  const row =
    snapshot.items.find((item) => item.id === snapshot.activeId && item.disabled !== true) ??
    firstEnabledRowItem(snapshot.items);
  return row === undefined ||
    !snapshot.columns.some((column) => column.id === columnId && column.disabled !== true)
    ? null
    : { rowId: row.id, columnId };
}

export function requestedRows(
  snapshot: TableSnapshot,
  selectedIds: readonly string[] | undefined,
  selectedId: string | null | undefined,
): readonly string[] {
  if (selectedIds !== undefined)
    return normalizeSelectedIds(
      snapshot.items,
      selectedIds,
      snapshot.selectionMode,
      "table.set-state",
    );
  return selectedId === undefined
    ? snapshot.selectedIds
    : selectedId === null
      ? Object.freeze([])
      : normalizeSelectedIds(
          snapshot.items,
          [selectedId],
          snapshot.selectionMode,
          "table.set-state",
        );
}

export function resolveRow(snapshot: TableSnapshot, value: string | number): number {
  const index =
    typeof value === "number" ? value : snapshot.items.findIndex((item) => item.id === value);
  if (
    !isFiniteInteger(index) ||
    index < 0 ||
    index >= snapshot.items.length ||
    snapshot.items[index]?.disabled === true
  ) {
    throw new ControllerInputError("table row must identify an enabled row");
  }
  return index;
}

export function resolveColumn(snapshot: TableSnapshot, value: string | number): number {
  const index =
    typeof value === "number" ? value : snapshot.columns.findIndex((column) => column.id === value);
  if (
    !isFiniteInteger(index) ||
    index < 0 ||
    index >= snapshot.columns.length ||
    snapshot.columns[index]?.disabled === true
  ) {
    throw new ControllerInputError("table column must identify an enabled column");
  }
  return index;
}

export function rowIds(cells: readonly TableCellAddress[]): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const cell of cells)
    if (!seen.has(cell.rowId)) {
      seen.add(cell.rowId);
      result.push(cell.rowId);
    }
  return Object.freeze(result);
}

export function firstEnabledRowItem(items: readonly ControllerItem[]): ControllerItem | undefined {
  return items.find((item) => item.disabled !== true);
}

export function firstEnabledColumnItem(
  columns: readonly TableColumnItem[],
): TableColumnItem | undefined {
  return columns.find((column) => column.disabled !== true);
}
