import {
  describeCause,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerItem,
  type ControllerResult,
} from "./shared.ts";
import { SelectionController } from "./selection-controller.ts";
import type { SelectionSnapshot } from "./selection.ts";
import {
  normalizeSelectedIds,
  selectionSnapshot,
  validateOptionalTargetId,
} from "./selection-model.ts";
import type {
  TableCellAddress,
  TableColumnItem,
  TableControllerOptions,
  TableCursorType,
  TableRowItem,
  TableSelectionState,
  TableSnapshot,
  TableViewport,
  TableViewportInput,
} from "./table-types.ts";
import {
  activeCellForCommit,
  asTableSnapshot,
  hasTableSelectionState,
  initialActiveCell,
  initialSelectedCells,
  initialSelectedColumns,
  isTableCursorType,
  makeTableSnapshot,
  normalizeCells,
  normalizeColumnIds,
  normalizeTableColumns,
  normalizeTableRows,
  normalizeTableViewport,
  requestedRows,
  requireCell,
  requireColumn,
  rowIds,
  retainedCellAnchor,
  retainedColumnAnchor,
  retainedTableCell,
  retainCells,
  retainColumnIds,
  revealTableViewport,
  sameCell,
  tableCursorType,
  tableSnapshotOrUndefined,
  tableResult,
  tableSelectionOptions,
  validCell,
} from "./table-model.ts";
import { sameTableSnapshot, sameViewport } from "./table-input.ts";

export class TableControllerCore extends SelectionController {
  protected tableSelectionExplicit = false;

  constructor(options: TableControllerOptions) {
    super(tableSelectionOptions(options));
    const columns = normalizeTableColumns(options.columns ?? []);
    const cursorType = tableCursorType(options);
    const activeCell = initialActiveCell(
      options,
      super.snapshot.items,
      columns,
      super.snapshot.activeId,
    );
    const selectedCells = initialSelectedCells(
      options,
      super.snapshot.items,
      columns,
      activeCell,
      cursorType,
    );
    const selectedColumns = initialSelectedColumns(options, columns, activeCell, cursorType);
    const viewport = revealTableViewport(
      normalizeTableViewport(options.viewport, super.snapshot.items.length, columns.length),
      activeCell,
      super.snapshot.items,
      columns,
    );
    this.tableSelectionExplicit = options.controlled === true || hasTableSelectionState(options);
    super.commit(
      makeTableSnapshot(
        super.snapshot,
        columns,
        cursorType,
        activeCell,
        selectedColumns,
        selectedCells,
        activeCell,
        activeCell?.columnId ?? null,
        viewport,
      ),
    );
  }

  override get snapshot(): TableSnapshot {
    return asTableSnapshot(super.snapshot);
  }

  get columns(): readonly TableColumnItem[] {
    return this.snapshot.columns;
  }

  get cursorType(): TableCursorType {
    return this.snapshot.cursorType;
  }

  get viewport(): TableViewport {
    return this.snapshot.viewport;
  }

  get selectedRowIds(): readonly string[] {
    return this.snapshot.selectedIds;
  }

  visibleRows(): readonly ControllerItem[] {
    return this.snapshot.visibleRowIndices.flatMap((index) => {
      const item = this.snapshot.items[index];
      return item === undefined ? [] : [item];
    });
  }

  visibleColumns(): readonly TableColumnItem[] {
    return this.snapshot.visibleColumnIndices.flatMap((index) => {
      const column = this.snapshot.columns[index];
      return column === undefined ? [] : [column];
    });
  }

  isCellSelected(cell: TableCellAddress): boolean {
    const target = validCell(this.snapshot, cell);
    if (target === undefined) return false;
    if (this.snapshot.cursorType === "row") return this.snapshot.selectedIds.includes(target.rowId);
    if (this.snapshot.cursorType === "column") {
      return this.snapshot.selectedColumnIds.includes(target.columnId);
    }
    return this.snapshot.selectedCells.some((candidate) => sameCell(candidate, target));
  }

  isCellFocused(cell: TableCellAddress): boolean {
    return sameCell(this.snapshot.activeCell, cell);
  }

  isColumnSelected(columnId: string): boolean {
    return this.snapshot.selectedColumnIds.includes(columnId);
  }

  setCursorType(cursorType: TableCursorType): ControllerResult<TableSnapshot> {
    const active = this.active("table.set-cursor-type");
    if (!active.ok) return active;
    if (!isTableCursorType(cursorType)) {
      return failure(
        invalidInput("table.set-cursor-type", String(cursorType), "cell, row, column, or none"),
      );
    }
    if (cursorType === this.snapshot.cursorType) return success(this.snapshot);
    const cell = this.snapshot.activeCell;
    const selectedCells =
      cursorType === "cell" && cell !== null && this.snapshot.selectedCells.length === 0
        ? [cell]
        : this.snapshot.selectedCells;
    const selectedColumns =
      cursorType === "column" &&
      this.snapshot.activeColumnId !== null &&
      this.snapshot.selectedColumnIds.length === 0
        ? [this.snapshot.activeColumnId]
        : this.snapshot.selectedColumnIds;
    return this.publish(
      makeTableSnapshot(
        this.snapshot,
        this.snapshot.columns,
        cursorType,
        cell,
        selectedColumns,
        selectedCells,
        this.snapshot.selectionAnchorCell,
        this.snapshot.selectionAnchorColumnId,
        this.snapshot.viewport,
        this.nextRevision(),
      ),
    );
  }

  override setItems(items: readonly ControllerItem[]): ControllerResult<TableSnapshot> {
    return tableResult(super.setItems(items));
  }

  setRows(
    rows: readonly (ControllerItem | TableRowItem | string)[],
  ): ControllerResult<TableSnapshot> {
    try {
      return this.setItems(normalizeTableRows(rows));
    } catch (cause: unknown) {
      return failure(invalidInput("table.set-rows", describeCause(cause), "bounded table rows"));
    }
  }

  override focus(itemId: string): ControllerResult<TableSnapshot> {
    return tableResult(super.focus(itemId));
  }

  override setState(state: TableSelectionState): ControllerResult<TableSnapshot> {
    const active = this.active("table.set-state");
    if (!active.ok) return active;
    if (state === null || typeof state !== "object") {
      return failure(invalidInput("table.set-state", "invalid", "a table selection state"));
    }
    try {
      const previous = this.snapshot;
      const activeCell = stateActiveCell(previous, state);
      const activeId = stateActiveRow(previous, state, activeCell);
      const selectedCells = stateSelectedCells(previous, state);
      const selectedColumns = stateSelectedColumns(previous, state);
      const selectedRows = stateSelectedRows(previous, state, selectedCells);
      const anchorCell = stateAnchorCell(previous, state, selectedCells);
      const anchorColumn = stateAnchorColumn(previous, state, selectedColumns);
      const base = selectionSnapshot(
        previous.items,
        activeId,
        selectedRows,
        state.selectionAnchorId ?? activeId ?? previous.selectionAnchorId,
        previous.selectionMode,
        previous.loop,
        previous.controlled,
        this.nextRevision(),
        previous,
        activeId,
      );
      this.tableSelectionExplicit = true;
      const viewport =
        state.viewport === undefined
          ? previous.viewport
          : normalizeTableViewport(
              { ...previous.viewport, ...state.viewport },
              previous.items.length,
              previous.columns.length,
            );
      const next = makeTableSnapshot(
        base,
        previous.columns,
        previous.cursorType,
        activeCell,
        selectedColumns,
        selectedCells,
        anchorCell,
        anchorColumn,
        viewport,
      );
      return sameTableSnapshot(previous, next) ? success(previous) : this.publish(next);
    } catch (cause: unknown) {
      return failure(invalidInput("table.set-state", describeCause(cause), "enabled table IDs"));
    }
  }

  override reconcile(state: TableSelectionState): ControllerResult<TableSnapshot> {
    return this.setState(state);
  }

  setColumns(columns: readonly (TableColumnItem | string)[]): ControllerResult<TableSnapshot> {
    const active = this.active("table.set-columns");
    if (!active.ok) return active;
    try {
      const normalized = normalizeTableColumns(columns);
      const cell = retainedTableCell(
        this.snapshot.activeCell,
        this.snapshot.activeId,
        this.snapshot.items,
        normalized,
      );
      const next = makeTableSnapshot(
        this.snapshot,
        normalized,
        this.snapshot.cursorType,
        cell,
        this.snapshot.selectedColumnIds,
        this.snapshot.selectedCells,
        this.snapshot.selectionAnchorCell,
        this.snapshot.selectionAnchorColumnId,
        normalizeTableViewport(
          this.snapshot.viewport,
          this.snapshot.items.length,
          normalized.length,
        ),
        this.nextRevision(),
      );
      return sameTableSnapshot(this.snapshot, next) ? success(this.snapshot) : this.publish(next);
    } catch (cause: unknown) {
      return failure(
        invalidInput("table.set-columns", describeCause(cause), "unique bounded columns"),
      );
    }
  }

  resize(viewport: TableViewportInput): ControllerResult<TableSnapshot> {
    const active = this.active("table.resize");
    if (!active.ok) return active;
    try {
      const nextViewport = revealTableViewport(
        normalizeTableViewport(
          { ...this.snapshot.viewport, ...viewport },
          this.snapshot.items.length,
          this.snapshot.columns.length,
        ),
        this.snapshot.activeCell,
        this.snapshot.items,
        this.snapshot.columns,
      );
      if (sameViewport(this.snapshot.viewport, nextViewport)) return success(this.snapshot);
      return this.publish(
        makeTableSnapshot(
          this.snapshot,
          this.snapshot.columns,
          this.snapshot.cursorType,
          this.snapshot.activeCell,
          this.snapshot.selectedColumnIds,
          this.snapshot.selectedCells,
          this.snapshot.selectionAnchorCell,
          this.snapshot.selectionAnchorColumnId,
          nextViewport,
          this.nextRevision(),
        ),
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput("table.resize", describeCause(cause), "a bounded table viewport"),
      );
    }
  }

  setViewport(viewport: TableViewportInput): ControllerResult<TableSnapshot> {
    return this.resize(viewport);
  }

  scrollTo(
    rowOffset: number,
    columnOffset = this.snapshot.viewport.columnOffset,
  ): ControllerResult<TableSnapshot> {
    return this.setOffsets(rowOffset, columnOffset, "table.scroll-to");
  }

  scrollBy(rowDelta: number, columnDelta = 0): ControllerResult<TableSnapshot> {
    if (!isFiniteInteger(rowDelta) || !isFiniteInteger(columnDelta)) {
      return failure(invalidInput("table.scroll", "invalid", "integer row and column deltas"));
    }
    return this.setOffsets(
      this.snapshot.viewport.rowOffset + rowDelta,
      this.snapshot.viewport.columnOffset + columnDelta,
      "table.scroll",
    );
  }

  scrollToVisible(cell = this.snapshot.activeCell): ControllerResult<TableSnapshot> {
    const active = this.active("table.scroll-to-visible");
    if (!active.ok) return active;
    if (cell === null || cell === undefined) return success(this.snapshot);
    try {
      const target = requireCell(this.snapshot, cell, "table.scroll-to-visible");
      const viewport = revealTableViewport(
        this.snapshot.viewport,
        target,
        this.snapshot.items,
        this.snapshot.columns,
      );
      return sameViewport(this.snapshot.viewport, viewport)
        ? success(this.snapshot)
        : this.publish(
            makeTableSnapshot(
              this.snapshot,
              this.snapshot.columns,
              this.snapshot.cursorType,
              this.snapshot.activeCell,
              this.snapshot.selectedColumnIds,
              this.snapshot.selectedCells,
              this.snapshot.selectionAnchorCell,
              this.snapshot.selectionAnchorColumnId,
              viewport,
              this.nextRevision(),
            ),
          );
    } catch (cause: unknown) {
      return failure(
        invalidInput("table.scroll-to-visible", describeCause(cause), "an enabled table cell"),
      );
    }
  }

  reveal(cell: TableCellAddress): ControllerResult<TableSnapshot> {
    return this.scrollToVisible(cell);
  }

  scrollToCell(cell: TableCellAddress): ControllerResult<TableSnapshot> {
    return this.scrollToVisible(cell);
  }

  protected override commit(next: SelectionSnapshot): ControllerResult<SelectionSnapshot> {
    const current = tableSnapshotOrUndefined(super.snapshot);
    if (current === undefined) return super.commit(next);
    const candidate = tableSnapshotOrUndefined(next) ?? current;
    const activeCell = activeCellForCommit(candidate, current);
    let selectedCells = retainCells(candidate.selectedCells, candidate.items, candidate.columns);
    if (
      candidate.cursorType === "cell" &&
      selectedCells.length === 0 &&
      !this.tableSelectionExplicit &&
      activeCell !== null
    )
      selectedCells = [activeCell];
    const selectedColumns = retainColumnIds(candidate.selectedColumnIds, candidate.columns);
    const changedData =
      candidate.items !== current.items ||
      candidate.columns !== current.columns ||
      !sameCell(activeCell, current.activeCell);
    const viewport = changedData
      ? revealTableViewport(candidate.viewport, activeCell, candidate.items, candidate.columns)
      : candidate.viewport;
    return super.commit(
      makeTableSnapshot(
        candidate,
        candidate.columns,
        candidate.cursorType,
        activeCell,
        selectedColumns,
        selectedCells,
        retainedCellAnchor(candidate, candidate.selectionAnchorCell, selectedCells),
        retainedColumnAnchor(candidate, candidate.selectionAnchorColumnId, selectedColumns),
        viewport,
      ),
    );
  }

  protected publish(next: TableSnapshot): ControllerResult<TableSnapshot> {
    return tableResult(this.commit(next));
  }

  protected setOffsets(
    rowOffset: number,
    columnOffset: number,
    operation: string,
  ): ControllerResult<TableSnapshot> {
    const active = this.active(operation);
    if (!active.ok) return active;
    if (!isFiniteInteger(rowOffset) || !isFiniteInteger(columnOffset))
      return failure(invalidInput(operation, "invalid", "integer table offsets"));
    try {
      const viewport = normalizeTableViewport(
        { ...this.snapshot.viewport, rowOffset, columnOffset },
        this.snapshot.items.length,
        this.snapshot.columns.length,
      );
      if (sameViewport(this.snapshot.viewport, viewport)) return success(this.snapshot);
      return this.publish(
        makeTableSnapshot(
          this.snapshot,
          this.snapshot.columns,
          this.snapshot.cursorType,
          this.snapshot.activeCell,
          this.snapshot.selectedColumnIds,
          this.snapshot.selectedCells,
          this.snapshot.selectionAnchorCell,
          this.snapshot.selectionAnchorColumnId,
          viewport,
          this.nextRevision(),
        ),
      );
    } catch (cause: unknown) {
      return failure(invalidInput(operation, describeCause(cause), "a bounded table viewport"));
    }
  }
}

function stateActiveCell(
  snapshot: TableSnapshot,
  state: TableSelectionState,
): TableCellAddress | null {
  const requested = state.activeCell !== undefined ? state.activeCell : state.focusedCell;
  if (requested !== undefined) {
    return requested === null ? null : requireCell(snapshot, requested, "table.set-state");
  }

  const hasRowAlias = state.activeId !== undefined || state.activeRowId !== undefined;
  const hasColumnAlias = state.activeColumnId !== undefined;
  if (!hasRowAlias && !hasColumnAlias) return snapshot.activeCell;

  const rowId = hasRowAlias
    ? state.activeId !== undefined
      ? validateOptionalTargetId(snapshot.items, state.activeId, "table.set-state")
      : validateOptionalTargetId(snapshot.items, state.activeRowId ?? null, "table.set-state")
    : (snapshot.activeCell?.rowId ?? snapshot.activeId);
  const columnId = hasColumnAlias
    ? state.activeColumnId === null
      ? null
      : requireColumn(snapshot.columns, state.activeColumnId, "table.set-state").id
    : snapshot.activeCell?.columnId;
  if (rowId === null || columnId === undefined || columnId === null) return null;
  return requireCell(snapshot, { rowId, columnId }, "table.set-state");
}

function stateActiveRow(
  snapshot: TableSnapshot,
  state: TableSelectionState,
  activeCell: TableCellAddress | null,
): string | null {
  const hasExplicitCell = state.activeCell !== undefined || state.focusedCell !== undefined;
  if (hasExplicitCell) return activeCell?.rowId ?? null;
  if (state.activeColumnId === null) return null;
  if (activeCell !== null) return activeCell.rowId;
  if (state.activeId !== undefined) {
    return validateOptionalTargetId(snapshot.items, state.activeId, "table.set-state");
  }
  if (state.activeRowId !== undefined) {
    return validateOptionalTargetId(snapshot.items, state.activeRowId, "table.set-state");
  }
  return snapshot.activeId;
}

function stateSelectedCells(
  snapshot: TableSnapshot,
  state: TableSelectionState,
): readonly TableCellAddress[] {
  if (state.selectedCells !== undefined) {
    return normalizeCells(snapshot, state.selectedCells, "table.set-state");
  }
  if (state.selectedCell === undefined) return snapshot.selectedCells;
  return state.selectedCell === null
    ? Object.freeze([])
    : [requireCell(snapshot, state.selectedCell, "table.set-state")];
}

function stateSelectedColumns(
  snapshot: TableSnapshot,
  state: TableSelectionState,
): readonly string[] {
  if (state.selectedColumnIds !== undefined) {
    return normalizeColumnIds(snapshot.columns, state.selectedColumnIds);
  }
  if (state.selectedColumns !== undefined) {
    return normalizeColumnIds(snapshot.columns, state.selectedColumns);
  }
  return snapshot.selectedColumnIds;
}

function stateSelectedRows(
  snapshot: TableSnapshot,
  state: TableSelectionState,
  selectedCells: readonly TableCellAddress[],
): readonly string[] {
  if (
    state.selectedIds !== undefined ||
    state.selectedRowIds !== undefined ||
    state.selectedId !== undefined
  ) {
    return requestedRows(snapshot, state.selectedIds ?? state.selectedRowIds, state.selectedId);
  }
  if (
    snapshot.cursorType === "cell" &&
    (state.selectedCells !== undefined || state.selectedCell !== undefined)
  ) {
    return normalizeSelectedIds(
      snapshot.items,
      rowIds(selectedCells),
      snapshot.selectionMode,
      "table.set-state",
    );
  }
  return snapshot.selectedIds;
}

function stateAnchorCell(
  snapshot: TableSnapshot,
  state: TableSelectionState,
  selectedCells: readonly TableCellAddress[],
): TableCellAddress | null {
  if (state.selectionAnchorCell === undefined) {
    return retainedCellAnchor(snapshot, snapshot.selectionAnchorCell, selectedCells);
  }
  return state.selectionAnchorCell === null
    ? null
    : requireCell(snapshot, state.selectionAnchorCell, "table.set-state");
}

function stateAnchorColumn(
  snapshot: TableSnapshot,
  state: TableSelectionState,
  selectedColumns: readonly string[],
): string | null {
  if (state.selectionAnchorColumnId === undefined) {
    return retainedColumnAnchor(snapshot, snapshot.selectionAnchorColumnId, selectedColumns);
  }
  return state.selectionAnchorColumnId === null
    ? null
    : requireColumn(snapshot.columns, state.selectionAnchorColumnId, "table.set-state").id;
}
