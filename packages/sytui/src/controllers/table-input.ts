import {
  invalidInput,
  isFiniteInteger,
  type ControllerInput,
  type ControllerItem,
  type ControllerResult,
  MAX_CONTROLLER_ITEMS,
  sameIds,
} from "./shared.ts";
import type { SelectionDispatch, SelectionEventKind } from "./selection.ts";
import { sameSnapshotContent } from "./selection-model.ts";
import type {
  TableCellAddress,
  TableColumnItem,
  TableDispatch,
  TableEvent,
  TableOperation,
  TableSelectionAction,
  TableSnapshot,
  TableTarget,
  TableViewport,
} from "./table-types.ts";
import { asTableSnapshot, sameCell } from "./table-model.ts";
import { omitUndefined } from "../runtime/optional.ts";
import { success, failure } from "../runtime/result.ts";

export function selectionAction(options: TableSelectionAction): {
  readonly toggle: boolean;
  readonly extend: boolean;
} {
  return typeof options === "boolean"
    ? { toggle: options, extend: false }
    : { toggle: options?.toggle === true, extend: options?.extend === true };
}

export function toggleCell(
  cells: readonly TableCellAddress[],
  target: TableCellAddress,
): readonly TableCellAddress[] {
  return cells.some((cell) => sameCell(cell, target))
    ? Object.freeze(cells.filter((cell) => !sameCell(cell, target)))
    : Object.freeze([...cells, target]);
}

export function toggleId(ids: readonly string[], target: string): readonly string[] {
  return ids.includes(target)
    ? Object.freeze(ids.filter((id) => id !== target))
    : Object.freeze([...ids, target]);
}

export function cellRange(
  snapshot: TableSnapshot,
  anchor: TableCellAddress | null,
  extent: TableCellAddress,
): readonly TableCellAddress[] {
  const start = anchor ?? extent;
  const startRow = snapshot.items.findIndex((item) => item.id === start.rowId);
  const endRow = snapshot.items.findIndex((item) => item.id === extent.rowId);
  const startColumn = snapshot.columns.findIndex((column) => column.id === start.columnId);
  const endColumn = snapshot.columns.findIndex((column) => column.id === extent.columnId);
  const size = (Math.abs(endRow - startRow) + 1) * (Math.abs(endColumn - startColumn) + 1);
  if (
    startRow < 0 ||
    endRow < 0 ||
    startColumn < 0 ||
    endColumn < 0 ||
    !Number.isSafeInteger(size) ||
    size > MAX_CONTROLLER_ITEMS
  )
    return Object.freeze([]);
  const result: TableCellAddress[] = [];
  for (let row = Math.min(startRow, endRow); row <= Math.max(startRow, endRow); row += 1)
    for (
      let column = Math.min(startColumn, endColumn);
      column <= Math.max(startColumn, endColumn);
      column += 1
    ) {
      const rowItem = snapshot.items[row];
      const columnItem = snapshot.columns[column];
      if (
        rowItem !== undefined &&
        rowItem.disabled !== true &&
        columnItem !== undefined &&
        columnItem.disabled !== true
      )
        result.push({ rowId: rowItem.id, columnId: columnItem.id });
    }
  return Object.freeze(result);
}

export function columnRange(
  snapshot: Pick<TableSnapshot, "columns">,
  anchor: string | null,
  extent: string,
): readonly string[] {
  const start =
    anchor === null
      ? snapshot.columns.findIndex((column) => column.id === extent)
      : snapshot.columns.findIndex((column) => column.id === anchor);
  const end = snapshot.columns.findIndex((column) => column.id === extent);
  if (start < 0 || end < 0) return Object.freeze([]);
  return Object.freeze(
    snapshot.columns
      .slice(Math.min(start, end), Math.max(start, end) + 1)
      .filter((column) => column.disabled !== true)
      .map((column) => column.id),
  );
}

export function allCells(snapshot: TableSnapshot): ControllerResult<readonly TableCellAddress[]> {
  const rows = snapshot.items.filter((item) => item.disabled !== true);
  const columns = enabledColumns(snapshot.columns);
  if (rows.length * columns.length > MAX_CONTROLLER_ITEMS)
    return failure(invalidInput("table.select-all", "too many cells", "a bounded cell selection"));
  return success(
    Object.freeze(
      rows.flatMap((row) => columns.map((column) => ({ rowId: row.id, columnId: column.id }))),
    ),
  );
}

export function enabledColumns(columns: readonly TableColumnItem[]): readonly TableColumnItem[] {
  return columns.filter((column) => column.disabled !== true);
}
export function firstRow(items: readonly ControllerItem[]): number {
  return items.findIndex((item) => item.disabled !== true);
}
export function lastRow(items: readonly ControllerItem[]): number {
  for (let index = items.length - 1; index >= 0; index -= 1)
    if (items[index]?.disabled !== true) return index;
  return -1;
}
export function firstColumn(columns: readonly TableColumnItem[]): number {
  return columns.findIndex((column) => column.disabled !== true);
}
export function lastColumn(columns: readonly TableColumnItem[]): number {
  for (let index = columns.length - 1; index >= 0; index -= 1)
    if (columns[index]?.disabled !== true) return index;
  return -1;
}
export function moveAxis(
  items: readonly { readonly disabled?: boolean }[],
  current: number,
  delta: number,
  loop: boolean,
): number | undefined {
  const enabled = items.flatMap((item, index) => (item.disabled === true ? [] : [index]));
  if (enabled.length === 0) return undefined;
  const position = enabled.indexOf(current);
  let origin = position;
  if (origin < 0) origin = delta >= 0 ? -1 : enabled.length;
  const candidate = origin + Math.max(-MAX_CONTROLLER_ITEMS, Math.min(MAX_CONTROLLER_ITEMS, delta));
  return loop
    ? enabled[((candidate % enabled.length) + enabled.length) % enabled.length]
    : enabled[Math.min(Math.max(candidate, 0), enabled.length - 1)];
}

export function sameViewport(left: TableViewport, right: TableViewport): boolean {
  return (
    left.rowOffset === right.rowOffset &&
    left.columnOffset === right.columnOffset &&
    left.rowCount === right.rowCount &&
    left.columnCount === right.columnCount
  );
}
export function sameTableSnapshot(left: TableSnapshot, right: TableSnapshot): boolean {
  return (
    sameSnapshotContent(left, right) &&
    sameIds(
      left.columns.map((column) => column.id),
      right.columns.map((column) => column.id),
    ) &&
    left.columns.every(
      (column, index) =>
        column.label === right.columns[index]?.label &&
        column.disabled === right.columns[index]?.disabled,
    ) &&
    sameCell(left.activeCell, right.activeCell) &&
    sameIds(left.selectedColumnIds, right.selectedColumnIds) &&
    left.selectedCells.length === right.selectedCells.length &&
    left.selectedCells.every((cell, index) => sameCell(cell, right.selectedCells[index] ?? null)) &&
    sameCell(left.selectionAnchorCell, right.selectionAnchorCell) &&
    left.selectionAnchorColumnId === right.selectionAnchorColumnId &&
    left.cursorType === right.cursorType &&
    sameViewport(left.viewport, right.viewport)
  );
}

export function tableEvent(
  kind: SelectionEventKind,
  rowId: string | null,
  snapshot: TableSnapshot,
  cell: TableCellAddress | null,
): TableEvent {
  return Object.freeze({
    kind,
    itemId: rowId,
    selectedIds: Object.freeze([...snapshot.selectedIds]),
    anchorId: snapshot.selectionAnchorId,
    target: snapshot.cursorType,
    rowId,
    columnId: cell?.columnId ?? snapshot.activeColumnId,
    cell: cell === null ? null : Object.freeze({ ...cell }),
  });
}
export function tableDispatch(
  result: ControllerResult<SelectionDispatch>,
  _snapshot: TableSnapshot,
): ControllerResult<TableDispatch> {
  if (!result.ok) return result;
  const event = result.value.event;
  const snapshot = asTableSnapshot(result.value.snapshot);
  return success(
    Object.freeze({
      commandId: result.value.commandId,
      changed: result.value.changed,
      activated: result.value.activated,
      snapshot,
      ...(event === undefined
        ? {}
        : { event: tableEvent(event.kind, event.itemId, snapshot, snapshot.activeCell) }),
    }),
  );
}

export function rowInput(
  input: ControllerInput,
  snapshot: TableSnapshot,
): ControllerResult<ControllerInput> {
  if (input.kind === "pointer" && input.gesture === "activate") {
    const target = rowTarget(input, snapshot);
    if (!target.ok) return target;
    return success({
      kind: "command",
      commandId: "selection.select",
      ...(target.value.rowIndex === undefined ? {} : { index: target.value.rowIndex }),
      ...(input.modifiers === undefined ? {} : { modifiers: input.modifiers }),
    });
  }
  if (input.kind !== "command") return success(input);
  const ids: Readonly<Record<string, string>> = {
    "table.select": "selection.select",
    "table.select-row": "selection.select",
    "table.toggle": "selection.toggle",
    "table.toggle-select": "selection.toggle",
    "table.select-all": "selection.select-all",
    "table.clear": "selection.clear-selection",
    "table.clear-selection": "selection.clear-selection",
    "table.selection.next": "selection.next",
    "table.selection.previous": "selection.previous",
    "table.selection.first": "selection.first",
    "table.selection.last": "selection.last",
    "table.selection.scroll": "selection.scroll",
  };
  const commandId = ids[input.commandId];
  return commandId === undefined ? success(input) : success({ ...input, commandId });
}

function rowTarget(
  input: Extract<ControllerInput, { readonly kind: "command" | "pointer" }>,
  snapshot: TableSnapshot,
): ControllerResult<TableTarget> {
  if (
    input.kind === "pointer" &&
    input.row !== undefined &&
    (input.row < 0 || input.row >= snapshot.viewport.rowCount)
  )
    return failure(invalidInput("table.target", String(input.row), "a visible table row"));
  const rowId = input.itemId ?? input.sourceId;
  const index =
    rowId === undefined
      ? pointerOrInputIndex(input, snapshot)
      : snapshot.items.findIndex((item) => item.id === rowId);
  if (
    index === undefined ||
    !isFiniteInteger(index) ||
    index < 0 ||
    index >= snapshot.items.length ||
    snapshot.items[index]?.disabled === true
  )
    return failure(invalidInput("table.target", String(index), "an enabled table row"));
  return success({ rowIndex: index });
}

export function operationForInput(
  input: ControllerInput,
  snapshot: TableSnapshot,
): ControllerResult<TableOperation> {
  if (input.kind === "keyboard") return keyboardOperation(input, snapshot);
  if (input.kind === "pointer") return pointerOperation(input, snapshot);
  return commandOperation(input, snapshot);
}

function keyboardOperation(
  input: Extract<ControllerInput, { readonly kind: "keyboard" }>,
  snapshot: TableSnapshot,
): ControllerResult<TableOperation> {
  const shift = input.modifiers?.includes("shift") === true;
  switch (input.key) {
    case "ArrowUp":
    case "k":
      return success({
        kind: "move",
        rowDelta: -1,
        columnDelta: 0,
        extend: shift,
        wrap: false,
        commandId: "table.move-row",
      });
    case "ArrowDown":
    case "j":
      return success({
        kind: "move",
        rowDelta: 1,
        columnDelta: 0,
        extend: shift,
        wrap: false,
        commandId: "table.move-row",
      });
    case "ArrowLeft":
      return success({
        kind: "move",
        rowDelta: 0,
        columnDelta: -1,
        extend: shift,
        wrap: false,
        commandId: "table.move-column",
      });
    case "ArrowRight":
      return success({
        kind: "move",
        rowDelta: 0,
        columnDelta: 1,
        extend: shift,
        wrap: false,
        commandId: "table.move-column",
      });
    case "Tab":
      return success({
        kind: "move",
        rowDelta: 0,
        columnDelta: shift ? -1 : 1,
        extend: false,
        wrap: true,
        commandId: "table.move-column",
      });
    case "Home":
      return success({
        kind: "edge",
        axis: input.modifiers?.includes("control") === true ? "both" : "column",
        end: "first",
        extend: shift,
        commandId: "table.first",
      });
    case "End":
      return success({
        kind: "edge",
        axis: input.modifiers?.includes("control") === true ? "both" : "column",
        end: "last",
        extend: shift,
        commandId: "table.last",
      });
    case "PageUp":
      return success({
        kind: "move",
        rowDelta: -snapshot.viewport.rowCount,
        columnDelta: 0,
        extend: shift,
        wrap: false,
        commandId: "table.page-up",
      });
    case "PageDown":
      return success({
        kind: "move",
        rowDelta: snapshot.viewport.rowCount,
        columnDelta: 0,
        extend: shift,
        wrap: false,
        commandId: "table.page-down",
      });
    case "Enter":
      return success({ kind: "activate", target: {}, commandId: "table.activate" });
    case " ":
      return success({
        kind: "select",
        target: {},
        toggle:
          input.modifiers?.includes("control") === true ||
          input.modifiers?.includes("meta") === true,
        extend: shift,
        commandId: "table.select",
      });
    case "a":
    case "A":
      return input.modifiers?.includes("control") === true ||
        input.modifiers?.includes("meta") === true
        ? success({ kind: "select-all", commandId: "table.select-all" })
        : failure(invalidInput("table.keyboard", input.key, "a supported table key"));
    default:
      return failure(invalidInput("table.keyboard", input.key, "a supported table key"));
  }
}

function pointerOperation(
  input: Extract<ControllerInput, { readonly kind: "pointer" }>,
  snapshot: TableSnapshot,
): ControllerResult<TableOperation> {
  if (input.gesture === "scroll")
    return success({
      kind: "scroll",
      rowDelta: input.deltaRow ?? input.delta ?? 0,
      columnDelta: input.deltaColumn ?? 0,
      commandId: "table.scroll",
    });
  if (input.gesture !== "activate")
    return failure(invalidInput("table.pointer", input.gesture, "activate or scroll"));
  const target = tableTarget(input, snapshot, true);
  if (!target.ok) return target;
  return success({
    kind: "select",
    target: target.value,
    toggle:
      input.modifiers?.includes("control") === true || input.modifiers?.includes("meta") === true,
    extend: input.modifiers?.includes("shift") === true,
    commandId: "table.select",
  });
}

function commandOperation(
  input: Extract<ControllerInput, { readonly kind: "command" }>,
  snapshot: TableSnapshot,
): ControllerResult<TableOperation> {
  const shift = input.modifiers?.includes("shift") === true;
  const toggle =
    input.modifiers?.includes("control") === true || input.modifiers?.includes("meta") === true;
  const movement: Readonly<Record<string, TableOperation>> = {
    "selection.next": {
      kind: "move",
      rowDelta: 1,
      columnDelta: 0,
      extend: shift,
      wrap: false,
      commandId: input.commandId,
    },
    "selection.previous": {
      kind: "move",
      rowDelta: -1,
      columnDelta: 0,
      extend: shift,
      wrap: false,
      commandId: input.commandId,
    },
    "table.selection.next": {
      kind: "move",
      rowDelta: 1,
      columnDelta: 0,
      extend: shift,
      wrap: false,
      commandId: input.commandId,
    },
    "table.selection.previous": {
      kind: "move",
      rowDelta: -1,
      columnDelta: 0,
      extend: shift,
      wrap: false,
      commandId: input.commandId,
    },
  };
  const direct = movement[input.commandId];
  if (direct !== undefined) return success(direct);
  if (input.commandId === "selection.first" || input.commandId === "table.selection.first")
    return success({
      kind: "edge",
      axis: "row",
      end: "first",
      extend: shift,
      commandId: input.commandId,
    });
  if (input.commandId === "selection.last" || input.commandId === "table.selection.last")
    return success({
      kind: "edge",
      axis: "row",
      end: "last",
      extend: shift,
      commandId: input.commandId,
    });
  if (input.commandId === "table.move" || input.commandId === "table.move-row")
    return moveCommand(input.amount, 0, input.commandId, shift);
  if (input.commandId === "table.move-column")
    return moveCommand(0, input.amount, input.commandId, shift);
  if (input.commandId === "table.scroll" || input.commandId === "virtualization.scroll")
    return success({
      kind: "scroll",
      rowDelta: input.amount ?? 0,
      columnDelta: 0,
      commandId: input.commandId,
    });
  if (input.commandId === "table.scroll-column")
    return success({
      kind: "scroll",
      rowDelta: 0,
      columnDelta: input.amount ?? 0,
      commandId: input.commandId,
    });
  if (input.commandId === "table.scroll-to")
    return success({
      kind: "scroll-to",
      rowOffset: input.index ?? 0,
      columnOffset: input.amount ?? 0,
      commandId: input.commandId,
    });
  const selection = selectionCommand(input, snapshot, shift, toggle);
  if (selection !== undefined) return selection;
  return failure(invalidInput("table.command", input.commandId, "a supported table command"));
}

function selectionCommand(
  input: Extract<ControllerInput, { readonly kind: "command" }>,
  snapshot: TableSnapshot,
  shift: boolean,
  toggle: boolean,
): ControllerResult<TableOperation> | undefined {
  if (input.commandId === "table.select-all" || input.commandId === "selection.select-all") {
    return success({ kind: "select-all", commandId: input.commandId });
  }
  if (
    [
      "table.clear",
      "table.clear-selection",
      "selection.clear",
      "selection.clear-selection",
    ].includes(input.commandId)
  ) {
    return success({ kind: "clear", commandId: input.commandId });
  }
  if (input.commandId === "table.activate" || input.commandId === "selection.activate") {
    return success({
      kind: "activate",
      target: tableTargetForCommand(input, snapshot),
      commandId: input.commandId,
    });
  }
  if (
    ![
      "table.select",
      "table.select-row",
      "table.select-cell",
      "table.select-column",
      "selection.select",
      "table.toggle",
      "table.toggle-select",
    ].includes(input.commandId)
  ) {
    return undefined;
  }
  return success(
    omitUndefined({
      kind: "select",
      target: tableTargetForCommand(input, snapshot),
      targetType: selectTargetType(input.commandId),
      toggle:
        input.commandId === "table.toggle" || input.commandId === "table.toggle-select" || toggle,
      extend: shift,
      commandId: input.commandId,
    }),
  );
}

function moveCommand(
  rowDelta: number | undefined,
  columnDelta: number | undefined,
  commandId: string,
  extend: boolean,
): ControllerResult<TableOperation> {
  const row = rowDelta ?? 0;
  const column = columnDelta ?? 0;
  return !isFiniteInteger(row) || !isFiniteInteger(column) || (row === 0 && column === 0)
    ? failure(invalidInput("table.command", commandId, "a non-zero integer movement"))
    : success({ kind: "move", rowDelta: row, columnDelta: column, extend, wrap: false, commandId });
}

type TableCommandInput = Extract<ControllerInput, { readonly kind: "command" }>;

function commandRowIndex(input: TableCommandInput): number | undefined {
  return input.commandId === "table.select-column" ? undefined : input.index;
}

function commandColumnIndex(input: TableCommandInput): number | undefined {
  if (input.commandId === "table.select-column") return input.index ?? input.amount;
  return input.commandId === "table.select-cell" ? input.amount : undefined;
}

function selectTargetType(commandId: string | undefined): "row" | "column" | "cell" | undefined {
  if (commandId === "table.select-row") return "row";
  if (commandId === "table.select-column") return "column";
  return commandId === "table.select-cell" ? "cell" : undefined;
}

function pointerOrInputIndex(
  input: Extract<ControllerInput, { readonly kind: "command" | "pointer" }>,
  snapshot: TableSnapshot,
): number | undefined {
  if (input.kind === "pointer" && input.row !== undefined) {
    return snapshot.viewport.rowOffset + input.row;
  }
  return input.index;
}

function tableTargetForCommand(
  input: Extract<ControllerInput, { readonly kind: "command" }>,
  snapshot: TableSnapshot,
): TableTarget {
  const rowId = input.itemId ?? input.sourceId;
  const stableColumn = tableColumnIdIndex(input.targetId, snapshot);
  const rowIndex =
    rowId === undefined
      ? commandRowIndex(input)
      : snapshot.items.findIndex((item) => item.id === rowId);
  const columnIndex = stableColumn ?? commandColumnIndex(input);
  return {
    ...(rowIndex === undefined ? {} : { rowIndex }),
    ...(columnIndex === undefined ? {} : { columnIndex }),
  };
}

function tableTarget(
  input: Extract<ControllerInput, { readonly kind: "command" | "pointer" }>,
  snapshot: TableSnapshot,
  coordinates: boolean,
): ControllerResult<TableTarget> {
  const rowIndex = tableTargetRowIndex(input, snapshot, coordinates);
  if (
    rowIndex !== undefined &&
    (!isFiniteInteger(rowIndex) ||
      rowIndex < 0 ||
      rowIndex >= snapshot.items.length ||
      snapshot.items[rowIndex]?.disabled === true)
  )
    return failure(invalidInput("table.target", String(rowIndex), "an enabled table row"));
  const columnIndex = tableTargetColumnIndex(input, snapshot, coordinates);
  if (
    columnIndex !== undefined &&
    (!isFiniteInteger(columnIndex) ||
      columnIndex < 0 ||
      columnIndex >= snapshot.columns.length ||
      snapshot.columns[columnIndex]?.disabled === true)
  )
    return failure(invalidInput("table.target", String(columnIndex), "an enabled table column"));
  return success({
    ...(rowIndex === undefined ? {} : { rowIndex }),
    ...(columnIndex === undefined ? {} : { columnIndex }),
  });
}

function tableTargetRowIndex(
  input: Extract<ControllerInput, { readonly kind: "command" | "pointer" }>,
  snapshot: TableSnapshot,
  coordinates: boolean,
): number | undefined {
  const rowId = input.itemId ?? input.sourceId;
  if (rowId !== undefined) return snapshot.items.findIndex((item) => item.id === rowId);
  if (
    tableColumnIdIndex(input.targetId, snapshot) !== undefined ||
    (input.kind === "command" && input.commandId === "table.select-column")
  )
    return undefined;
  if (coordinates && input.kind === "pointer" && input.row !== undefined) {
    if (!isFiniteInteger(input.row) || input.row < 0 || input.row >= snapshot.viewport.rowCount)
      return input.row;
    return snapshot.viewport.rowOffset + input.row;
  }
  return input.index;
}

function tableTargetColumnIndex(
  input: Extract<ControllerInput, { readonly kind: "command" | "pointer" }>,
  snapshot: TableSnapshot,
  coordinates: boolean,
): number | undefined {
  const stableColumn = tableColumnIdIndex(input.targetId, snapshot);
  if (stableColumn !== undefined) return stableColumn;
  if (coordinates && input.kind === "pointer" && input.column !== undefined) {
    if (
      !isFiniteInteger(input.column) ||
      input.column < 0 ||
      input.column >= snapshot.viewport.columnCount
    )
      return input.column;
    return snapshot.viewport.columnOffset + input.column;
  }
  if (input.kind !== "command") return undefined;
  if (input.commandId === "table.select-cell") return input.amount;
  if (input.commandId === "table.select-column") return input.index ?? input.amount;
  return undefined;
}

function tableColumnIdIndex(
  targetId: string | undefined,
  snapshot: TableSnapshot,
): number | undefined {
  if (targetId === undefined) return undefined;
  const index = snapshot.columns.findIndex((column) => column.id === targetId);
  return index < 0 ? undefined : index;
}

export function resolveTarget(
  snapshot: TableSnapshot,
  target: TableTarget,
): ControllerResult<{ readonly rowId: string; readonly columnId: string }> {
  const row =
    target.rowIndex === undefined
      ? activeItem(snapshot.items, snapshot.activeCell?.rowId)
      : snapshot.items[target.rowIndex];
  const column =
    target.columnIndex === undefined
      ? activeItem(snapshot.columns, snapshot.activeCell?.columnId)
      : snapshot.columns[target.columnIndex];
  if (row === undefined || row.disabled === true) {
    return failure(invalidInput("table.select", "missing row", "an enabled row"));
  }
  if (column === undefined || column.disabled === true) {
    return failure(invalidInput("table.select", "missing column", "an enabled column"));
  }
  return success({ rowId: row.id, columnId: column.id });
}

function activeItem<Item extends { readonly id: string }>(
  items: readonly Item[],
  activeId: string | undefined,
): Item | undefined {
  return activeId === undefined ? undefined : items.find((item) => item.id === activeId);
}
