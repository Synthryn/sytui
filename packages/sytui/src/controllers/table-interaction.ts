import { unreachable } from "../runtime/unreachable.ts";
import {
  ControllerInputError,
  describeCause,
  invalidInput,
  isFiniteInteger,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import type { SelectionEventKind } from "./selection.ts";
import { selectionSnapshot } from "./selection-model.ts";
import type {
  TableCellAddress,
  TableDispatch,
  TableOperation,
  TableSelectionAction,
  TableSnapshot,
} from "./table-types.ts";
import {
  cellWithColumn,
  makeTableSnapshot,
  requireCell,
  requireColumn,
  resolveColumn,
  resolveRow,
  rowIds,
  tableResult,
} from "./table-model.ts";
import {
  allCells,
  cellRange,
  columnRange,
  enabledColumns,
  firstColumn,
  firstRow,
  lastColumn,
  lastRow,
  moveAxis,
  operationForInput,
  resolveTarget,
  rowInput,
  sameTableSnapshot,
  selectionAction,
  tableDispatch,
  tableEvent,
  toggleCell,
  toggleId,
} from "./table-input.ts";
import { TableControllerCore } from "./table-core.ts";
import { success, failure } from "../runtime/result.ts";

function unchangedTableDispatch(
  commandId: string,
  snapshot: TableSnapshot,
): ControllerResult<TableDispatch> {
  return success(
    Object.freeze({
      commandId,
      changed: false,
      activated: false,
      snapshot,
    }),
  );
}

export class TableController extends TableControllerCore {
  focusCell(cell: TableCellAddress): ControllerResult<TableSnapshot> {
    const active = this.active("table.focus-cell");
    if (!active.ok) return active;
    try {
      const target = requireCell(this.snapshot, cell, "table.focus-cell");
      const result = this.focusCellDispatch(target, false, "table.focus-cell");
      return result.ok ? success(result.value.snapshot) : result;
    } catch (cause: unknown) {
      return failure(
        invalidInput("table.focus-cell", describeCause(cause), "an enabled table cell"),
      );
    }
  }

  selectCell(
    cell: TableCellAddress,
    options?: TableSelectionAction,
  ): ControllerResult<TableSnapshot> {
    const active = this.active("table.select-cell");
    if (!active.ok) return active;
    if (this.snapshot.cursorType === "none") return success(this.snapshot);
    try {
      const target = requireCell(this.snapshot, cell, "table.select-cell");
      const action = selectionAction(options);
      const result = this.selectCellDispatch(
        target,
        action.toggle,
        action.extend,
        "table.select-cell",
      );
      return result.ok ? success(result.value.snapshot) : result;
    } catch (cause: unknown) {
      return failure(
        invalidInput("table.select-cell", describeCause(cause), "an enabled table cell"),
      );
    }
  }

  selectColumn(
    column: string | number,
    options?: TableSelectionAction,
  ): ControllerResult<TableSnapshot> {
    const active = this.active("table.select-column");
    if (!active.ok) return active;
    if (this.snapshot.cursorType === "none") return success(this.snapshot);
    try {
      const index = resolveColumn(this.snapshot, column);
      const target = this.snapshot.columns[index];
      if (target === undefined || target.disabled === true)
        throw new ControllerInputError("column is disabled");
      const action = selectionAction(options);
      const result = this.selectColumnDispatch(
        target.id,
        action.toggle,
        action.extend,
        "table.select-column",
      );
      return result.ok ? success(result.value.snapshot) : result;
    } catch (cause: unknown) {
      return failure(
        invalidInput("table.select-column", describeCause(cause), "an enabled column"),
      );
    }
  }

  selectRow(row: string | number, options?: TableSelectionAction): ControllerResult<TableSnapshot> {
    const active = this.active("table.select-row");
    if (!active.ok) return active;
    if (this.snapshot.cursorType === "none") return success(this.snapshot);
    try {
      const index = resolveRow(this.snapshot, row);
      const action = selectionAction(options);
      const modifiers = Object.freeze([
        ...(action.toggle ? ["control" as const] : []),
        ...(action.extend ? ["shift" as const] : []),
      ]);
      const result = tableDispatch(
        super.dispatch({ kind: "command", commandId: "selection.select", index, modifiers }),
        this.snapshot,
      );
      return result.ok ? success(result.value.snapshot) : result;
    } catch (cause: unknown) {
      return failure(invalidInput("table.select-row", describeCause(cause), "an enabled row"));
    }
  }

  override dispatch(input: ControllerInput): ControllerResult<TableDispatch> {
    const active = this.active("table.dispatch");
    if (!active.ok) return active;
    if (this.snapshot.cursorType === "row") return this.dispatchRow(input);
    const operation = operationForInput(input, this.snapshot);
    if (!operation.ok) return operation;
    return this.apply(operation.value);
  }

  move(rowDelta: number, columnDelta: number, extend = false): ControllerResult<TableSnapshot> {
    const active = this.active("table.move");
    if (!active.ok) return active;
    if (!isFiniteInteger(rowDelta) || !isFiniteInteger(columnDelta)) {
      return failure(invalidInput("table.move", "invalid", "integer row and column deltas"));
    }
    const result = this.moveOperation({
      kind: "move",
      rowDelta,
      columnDelta,
      extend,
      wrap: false,
      commandId: "table.move",
    });
    return result.ok ? success(result.value.snapshot) : result;
  }

  select(cell: TableCellAddress, options?: TableSelectionAction): ControllerResult<TableSnapshot> {
    return this.selectCell(cell, options);
  }

  private dispatchRow(input: ControllerInput): ControllerResult<TableDispatch> {
    if (input.kind === "pointer" && input.gesture === "scroll") return this.scrollDispatch(input);
    if (input.kind === "keyboard" && (input.key === "PageUp" || input.key === "PageDown")) {
      return this.apply({
        kind: "move",
        rowDelta:
          input.key === "PageUp"
            ? -this.snapshot.viewport.rowCount
            : this.snapshot.viewport.rowCount,
        columnDelta: 0,
        extend: input.modifiers?.includes("shift") === true,
        wrap: false,
        commandId: input.key === "PageUp" ? "table.page-up" : "table.page-down",
      });
    }
    if (
      input.kind === "command" &&
      (input.commandId.startsWith("table.") || input.commandId.startsWith("virtualization."))
    ) {
      if (
        [
          "table.select-cell",
          "table.select-column",
          "table.scroll",
          "table.scroll-to",
          "virtualization.scroll",
        ].includes(input.commandId)
      ) {
        const operation = operationForInput(input, this.snapshot);
        if (!operation.ok) return operation;
        return this.apply(operation.value);
      }
    }
    const translated = rowInput(input, this.snapshot);
    if (!translated.ok) return translated;
    return tableDispatch(super.dispatch(translated.value), this.snapshot);
  }

  private apply(operation: TableOperation): ControllerResult<TableDispatch> {
    switch (operation.kind) {
      case "move":
        return this.moveOperation(operation);
      case "edge":
        return this.edge(operation);
      case "select":
        return this.selectTarget(operation);
      case "activate":
        return this.activate(operation);
      case "select-all":
        return this.selectAll(operation.commandId);
      case "clear":
        return this.clear(operation.commandId);
      case "scroll":
        return this.scrollDispatch(operation);
      case "scroll-to":
        return this.scrollToDispatch(operation);
      default:
        return unreachable(operation);
    }
  }

  private moveOperation(
    operation: Extract<TableOperation, { readonly kind: "move" }>,
  ): ControllerResult<TableDispatch> {
    const active = this.snapshot.activeCell;
    if (active === null)
      return failure(invalidInput("table.move", "empty", "an enabled table cell"));
    const row = this.snapshot.items.findIndex((item) => item.id === active.rowId);
    const column = this.snapshot.columns.findIndex((item) => item.id === active.columnId);
    let nextRow = moveAxis(this.snapshot.items, row, operation.rowDelta, this.snapshot.loop);
    let nextColumn = moveAxis(
      this.snapshot.columns,
      column,
      operation.columnDelta,
      this.snapshot.loop,
    );
    if (operation.wrap && operation.columnDelta !== 0 && nextColumn === column) {
      const wrapped = moveAxis(this.snapshot.items, row, operation.columnDelta, this.snapshot.loop);
      if (wrapped !== undefined && wrapped !== row) {
        nextRow = wrapped;
        nextColumn =
          operation.columnDelta > 0
            ? firstColumn(this.snapshot.columns)
            : lastColumn(this.snapshot.columns);
      }
    }
    if (nextRow === undefined || nextColumn === undefined)
      return failure(invalidInput("table.move", "empty", "an enabled table axis"));
    const rowItem = this.snapshot.items[nextRow];
    const columnItem = this.snapshot.columns[nextColumn];
    if (rowItem === undefined || columnItem === undefined)
      return failure(invalidInput("table.move", "outside", "an enabled table cell"));
    return this.focusCellDispatch(
      { rowId: rowItem.id, columnId: columnItem.id },
      operation.extend,
      operation.commandId,
    );
  }

  private edge(
    operation: Extract<TableOperation, { readonly kind: "edge" }>,
  ): ControllerResult<TableDispatch> {
    const active = this.snapshot.activeCell;
    const row =
      operation.axis === "column" && active !== null
        ? this.snapshot.items.findIndex((item) => item.id === active.rowId)
        : operation.end === "first"
          ? firstRow(this.snapshot.items)
          : lastRow(this.snapshot.items);
    const column =
      operation.axis === "row" && active !== null
        ? this.snapshot.columns.findIndex((item) => item.id === active.columnId)
        : operation.end === "first"
          ? firstColumn(this.snapshot.columns)
          : lastColumn(this.snapshot.columns);
    if (row < 0 || column < 0)
      return failure(invalidInput("table.edge", "empty", "an enabled table cell"));
    const rowItem = this.snapshot.items[row];
    const columnItem = this.snapshot.columns[column];
    if (rowItem === undefined || columnItem === undefined)
      return failure(invalidInput("table.edge", "outside", "an enabled table cell"));
    return this.focusCellDispatch(
      { rowId: rowItem.id, columnId: columnItem.id },
      operation.extend,
      operation.commandId,
    );
  }

  private selectTarget(
    operation: Extract<TableOperation, { readonly kind: "select" }>,
  ): ControllerResult<TableDispatch> {
    if (this.snapshot.cursorType === "none") {
      return unchangedTableDispatch(operation.commandId, this.snapshot);
    }
    const targetType = operation.targetType ?? this.snapshot.cursorType;
    const target = resolveTarget(this.snapshot, operation.target);
    if (!target.ok) return target;
    if (targetType === "row") {
      const index = this.snapshot.items.findIndex((item) => item.id === target.value.rowId);
      return tableDispatch(
        super.dispatch({
          kind: "command",
          commandId: "selection.select",
          index,
          modifiers: Object.freeze([
            ...(operation.toggle ? ["control" as const] : []),
            ...(operation.extend ? ["shift" as const] : []),
          ]),
        }),
        this.snapshot,
      );
    }
    if (targetType === "column")
      return this.selectColumnDispatch(
        target.value.columnId,
        operation.toggle,
        operation.extend,
        operation.commandId,
      );
    return this.selectCellDispatch(
      { rowId: target.value.rowId, columnId: target.value.columnId },
      operation.toggle,
      operation.extend,
      operation.commandId,
    );
  }

  private activate(
    operation: Extract<TableOperation, { readonly kind: "activate" }>,
  ): ControllerResult<TableDispatch> {
    const target = resolveTarget(this.snapshot, operation.target);
    if (!target.ok) return target;
    const cell = { rowId: target.value.rowId, columnId: target.value.columnId };
    return success(
      Object.freeze({
        commandId: operation.commandId,
        changed: false,
        activated: true,
        snapshot: this.snapshot,
        event: tableEvent("activate", cell.rowId, this.snapshot, cell),
      }),
    );
  }

  private selectAll(commandId: string): ControllerResult<TableDispatch> {
    if (this.snapshot.cursorType === "none") {
      return unchangedTableDispatch(commandId, this.snapshot);
    }
    if (this.snapshot.cursorType === "row")
      return tableDispatch(
        super.dispatch({ kind: "command", commandId: "selection.select-all" }),
        this.snapshot,
      );
    if (this.snapshot.cursorType === "column")
      return this.selectColumnIds(
        this.snapshot.selectionMode === "single"
          ? this.snapshot.activeColumnId === null
            ? []
            : [this.snapshot.activeColumnId]
          : enabledColumns(this.snapshot.columns).map((column) => column.id),
        commandId,
      );
    const all = allCells(this.snapshot);
    if (this.snapshot.selectionMode === "single") {
      return this.selectCells(
        this.snapshot.activeCell === null ? [] : [this.snapshot.activeCell],
        this.snapshot.activeCell,
        commandId,
      );
    }
    return all.ok ? this.selectCells(all.value, this.snapshot.activeCell, commandId) : all;
  }

  private clear(commandId: string): ControllerResult<TableDispatch> {
    if (this.snapshot.cursorType === "row")
      return tableDispatch(
        super.dispatch({ kind: "command", commandId: "selection.clear-selection" }),
        this.snapshot,
      );
    this.tableSelectionExplicit = true;
    const base = selectionSnapshot(
      this.snapshot.items,
      this.snapshot.activeId,
      this.snapshot.cursorType === "cell" ? [] : this.snapshot.selectedIds,
      null,
      this.snapshot.selectionMode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
      this.snapshot.focusedId,
    );
    const next = makeTableSnapshot(
      base,
      this.snapshot.columns,
      this.snapshot.cursorType,
      this.snapshot.activeCell,
      [],
      [],
      null,
      null,
      this.snapshot.viewport,
    );
    return this.dispatchCommit(next, commandId, "clear", null);
  }

  private scrollDispatch(
    command:
      | Extract<TableOperation, { readonly kind: "scroll" }>
      | Extract<ControllerInput, { readonly kind: "pointer" }>,
  ): ControllerResult<TableDispatch> {
    const rowDelta =
      command.kind === "pointer" ? (command.deltaRow ?? command.delta ?? 0) : command.rowDelta;
    const columnDelta =
      command.kind === "pointer" ? (command.deltaColumn ?? 0) : command.columnDelta;
    if (
      !isFiniteInteger(rowDelta) ||
      !isFiniteInteger(columnDelta) ||
      (rowDelta === 0 && columnDelta === 0)
    )
      return failure(invalidInput("table.scroll", "missing delta", "a non-zero integer delta"));
    const previous = this.snapshot;
    const moved = this.setOffsets(
      previous.viewport.rowOffset + rowDelta,
      previous.viewport.columnOffset + columnDelta,
      "table.scroll",
    );
    if (!moved.ok) return moved;
    return success(
      Object.freeze({
        commandId: command.kind === "pointer" ? "table.scroll" : command.commandId,
        changed: moved.value.revision !== previous.revision,
        activated: false,
        snapshot: moved.value,
      }),
    );
  }

  private scrollToDispatch(
    operation: Extract<TableOperation, { readonly kind: "scroll-to" }>,
  ): ControllerResult<TableDispatch> {
    const previous = this.snapshot;
    const moved = this.scrollTo(operation.rowOffset, operation.columnOffset);
    if (!moved.ok) return moved;
    return success(
      Object.freeze({
        commandId: operation.commandId,
        changed: moved.value.revision !== previous.revision,
        activated: false,
        snapshot: moved.value,
      }),
    );
  }

  private focusCellDispatch(
    cell: TableCellAddress,
    extend: boolean,
    commandId: string,
  ): ControllerResult<TableDispatch> {
    const previous = this.snapshot;
    const selectedCells =
      previous.cursorType === "cell" && extend && previous.selectionMode === "multiple"
        ? cellRange(previous, previous.selectionAnchorCell ?? previous.activeCell, cell)
        : previous.selectedCells;
    const selectedColumns =
      previous.cursorType === "column" && extend && previous.selectionMode === "multiple"
        ? columnRange(previous, previous.selectionAnchorColumnId, cell.columnId)
        : previous.selectedColumnIds;
    const base = selectionSnapshot(
      previous.items,
      cell.rowId,
      previous.cursorType === "cell" ? rowIds(selectedCells) : previous.selectedIds,
      extend ? (previous.selectionAnchorId ?? cell.rowId) : previous.selectionAnchorId,
      previous.selectionMode,
      previous.loop,
      previous.controlled,
      this.nextRevision(),
      previous,
      cell.rowId,
    );
    if (extend) this.tableSelectionExplicit = true;
    const next = makeTableSnapshot(
      base,
      previous.columns,
      previous.cursorType,
      cell,
      selectedColumns,
      selectedCells,
      extend
        ? (previous.selectionAnchorCell ?? previous.activeCell ?? cell)
        : previous.selectionAnchorCell,
      extend
        ? (previous.selectionAnchorColumnId ?? previous.activeColumnId ?? cell.columnId)
        : previous.selectionAnchorColumnId,
      previous.viewport,
    );
    return this.dispatchCommit(
      next,
      commandId,
      extend && previous.selectionMode === "multiple" ? "range" : "focus",
      cell,
    );
  }

  private selectCellDispatch(
    cell: TableCellAddress,
    toggle: boolean,
    extend: boolean,
    commandId: string,
  ): ControllerResult<TableDispatch> {
    const previous = this.snapshot;
    const selectedCells =
      extend && previous.selectionMode === "multiple"
        ? cellRange(previous, previous.selectionAnchorCell ?? previous.activeCell, cell)
        : toggle && previous.selectionMode === "multiple"
          ? toggleCell(previous.selectedCells, cell)
          : [cell];
    const anchor = extend ? (previous.selectionAnchorCell ?? previous.activeCell ?? cell) : cell;
    const base = selectionSnapshot(
      previous.items,
      cell.rowId,
      rowIds(selectedCells),
      anchor.rowId,
      previous.selectionMode,
      previous.loop,
      previous.controlled,
      this.nextRevision(),
      previous,
      cell.rowId,
    );
    this.tableSelectionExplicit = true;
    return this.dispatchCommit(
      makeTableSnapshot(
        base,
        previous.columns,
        previous.cursorType,
        cell,
        previous.selectedColumnIds,
        selectedCells,
        anchor,
        previous.selectionAnchorColumnId,
        previous.viewport,
      ),
      commandId,
      extend ? "range" : toggle ? "toggle" : "select",
      cell,
    );
  }

  private selectColumnDispatch(
    columnId: string,
    toggle: boolean,
    extend: boolean,
    commandId: string,
  ): ControllerResult<TableDispatch> {
    const previous = this.snapshot;
    requireColumn(previous.columns, columnId, "table.select-column");
    const selected =
      extend && previous.selectionMode === "multiple"
        ? columnRange(previous, previous.selectionAnchorColumnId, columnId)
        : toggle && previous.selectionMode === "multiple"
          ? toggleId(previous.selectedColumnIds, columnId)
          : [columnId];
    const cell = cellWithColumn(previous, columnId);
    if (cell === null)
      return failure(invalidInput("table.select-column", columnId, "a column with an enabled row"));
    this.tableSelectionExplicit = true;
    const base = selectionSnapshot(
      previous.items,
      cell.rowId,
      previous.selectedIds,
      previous.selectionAnchorId,
      previous.selectionMode,
      previous.loop,
      previous.controlled,
      this.nextRevision(),
      previous,
      cell.rowId,
    );
    return this.dispatchCommit(
      makeTableSnapshot(
        base,
        previous.columns,
        previous.cursorType,
        cell,
        selected,
        previous.selectedCells,
        previous.selectionAnchorCell,
        extend ? (previous.selectionAnchorColumnId ?? columnId) : previous.selectionAnchorColumnId,
        previous.viewport,
      ),
      commandId,
      extend ? "range" : toggle ? "toggle" : "select",
      cell,
    );
  }

  private selectCells(
    cells: readonly TableCellAddress[],
    activeCell: TableCellAddress | null,
    commandId: string,
  ): ControllerResult<TableDispatch> {
    const base = selectionSnapshot(
      this.snapshot.items,
      activeCell?.rowId ?? this.snapshot.activeId,
      rowIds(cells),
      activeCell?.rowId ?? null,
      this.snapshot.selectionMode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
      activeCell?.rowId ?? this.snapshot.focusedId,
    );
    this.tableSelectionExplicit = true;
    return this.dispatchCommit(
      makeTableSnapshot(
        base,
        this.snapshot.columns,
        this.snapshot.cursorType,
        activeCell,
        this.snapshot.selectedColumnIds,
        cells,
        activeCell,
        this.snapshot.selectionAnchorColumnId,
        this.snapshot.viewport,
      ),
      commandId,
      "select",
      activeCell,
    );
  }

  private selectColumnIds(
    ids: readonly string[],
    commandId: string,
  ): ControllerResult<TableDispatch> {
    const activeCell =
      ids[0] === undefined ? this.snapshot.activeCell : cellWithColumn(this.snapshot, ids[0]);
    const base = selectionSnapshot(
      this.snapshot.items,
      activeCell?.rowId ?? this.snapshot.activeId,
      this.snapshot.selectedIds,
      this.snapshot.selectionAnchorId,
      this.snapshot.selectionMode,
      this.snapshot.loop,
      this.snapshot.controlled,
      this.nextRevision(),
      this.snapshot,
      activeCell?.rowId ?? this.snapshot.focusedId,
    );
    this.tableSelectionExplicit = true;
    return this.dispatchCommit(
      makeTableSnapshot(
        base,
        this.snapshot.columns,
        this.snapshot.cursorType,
        activeCell,
        ids,
        this.snapshot.selectedCells,
        this.snapshot.selectionAnchorCell,
        ids[0] ?? null,
        this.snapshot.viewport,
      ),
      commandId,
      "select",
      activeCell,
    );
  }

  private dispatchCommit(
    previous: TableSnapshot,
    commandId: string,
    kind: SelectionEventKind,
    cell: TableCellAddress | null,
  ): ControllerResult<TableDispatch> {
    if (sameTableSnapshot(this.snapshot, previous)) {
      return success(
        Object.freeze({
          commandId,
          changed: false,
          activated: false,
          snapshot: this.snapshot,
          event: tableEvent(kind, cell?.rowId ?? null, this.snapshot, cell),
        }),
      );
    }
    const committed = tableResult(this.commit(previous));
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        commandId,
        changed: true,
        activated: false,
        snapshot: committed.value,
        event: tableEvent(kind, cell?.rowId ?? null, committed.value, cell),
      }),
    );
  }
}
