import {
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import type {
  CellRangeAddress,
  CellRangeAxisInput,
  CellRangeAxisItem,
  CellRangeChange,
  CellRangeColumn,
  CellRangeControllerOptions,
  CellRangeEditSnapshot,
  CellRangeOperation,
  CellRangeRow,
  CellRangeSelection,
  CellRangeSnapshot,
  CellRangeViewport,
  CellRangeViewportInput,
  CellRangeValue,
} from "./cell-range.ts";
import {
  MAX_CELL_RANGE_AXIS_ITEMS,
  MAX_CELL_RANGE_PASTE_AXIS,
  MAX_CELL_RANGE_PASTE_BYTES,
  MAX_CELL_RANGE_TRANSACTION_CELLS,
  MAX_CELL_RANGE_VALUE_LENGTH,
} from "./cell-range-limits.ts";
export function normalizeAxis(
  items: readonly CellRangeAxisInput[],
  name: string,
): readonly CellRangeAxisItem[] {
  if (items.length > MAX_CELL_RANGE_AXIS_ITEMS) {
    throw new ControllerInputError(
      `${name} must contain at most ${MAX_CELL_RANGE_AXIS_ITEMS} items`,
    );
  }
  const seen = new Set<string>();
  const normalized: CellRangeAxisItem[] = [];
  for (const item of items) {
    const value = typeof item === "string" ? { id: item } : item;
    if (!isRecord(value)) throw new ControllerInputError(`${name} must contain bounded identities`);
    const id = value.id;
    const label = value.label;
    const disabled = value.disabled;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.length > 256 ||
      (label !== undefined && (typeof label !== "string" || label.length > 4_096)) ||
      (disabled !== undefined && typeof disabled !== "boolean")
    ) {
      throw new ControllerInputError(`${name} must contain bounded identities`);
    }
    if (seen.has(id)) throw new ControllerInputError(`${name} IDs must be unique`);
    seen.add(id);
    normalized.push(
      Object.freeze({
        id,
        ...(label === undefined ? {} : { label }),
        ...(disabled === true ? { disabled: true } : {}),
      }),
    );
  }
  return Object.freeze(normalized);
}

export function buildPasteChanges(
  matrix: readonly (readonly string[])[],
  target: { readonly row: number; readonly column: number },
  snapshot: CellRangeSnapshot,
  isDisabled: (row: number, column: number, cell: CellRangeAddress) => boolean,
  changeFor: (cell: CellRangeAddress, value: string) => CellRangeChange,
): ControllerResult<readonly CellRangeChange[]> {
  const selected = snapshot.selection;
  const fillSelection =
    matrix.length === 1 &&
    (matrix[0]?.length ?? 0) === 1 &&
    selected !== null &&
    (selected.rowCount > 1 || selected.columnCount > 1);
  const rowCount = fillSelection ? (selected?.rowCount ?? 0) : matrix.length;
  const columnCount = fillSelection ? (selected?.columnCount ?? 0) : (matrix[0]?.length ?? 0);
  if (!validPasteDimensions(rowCount, columnCount, target, snapshot)) {
    return failure(
      invalidInput("cell-range.paste", "outside grid", "a bounded rectangle inside the grid"),
    );
  }
  const changes: CellRangeChange[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    for (let column = 0; column < columnCount; column += 1) {
      const rowItem = snapshot.rows[target.row + row];
      const columnItem = snapshot.columns[target.column + column];
      if (rowItem === undefined || columnItem === undefined) {
        return failure(invalidInput("cell-range.paste", "outside grid", "a bounded rectangle"));
      }
      const cell = freezeAddress({ rowId: rowItem.id, columnId: columnItem.id });
      if (isDisabled(target.row + row, target.column + column, cell)) {
        return failure(invalidInput("cell-range.paste", "disabled", "enabled target cells"));
      }
      const sourceValue = fillSelection ? (matrix[0]?.[0] ?? "") : (matrix[row]?.[column] ?? "");
      changes.push(changeFor(cell, sourceValue));
    }
  }
  return success(Object.freeze(changes));
}

function validPasteDimensions(
  rowCount: number,
  columnCount: number,
  target: { readonly row: number; readonly column: number },
  snapshot: CellRangeSnapshot,
): boolean {
  if (rowCount < 1 || columnCount < 1) return false;
  if (rowCount > MAX_CELL_RANGE_PASTE_AXIS || columnCount > MAX_CELL_RANGE_PASTE_AXIS) return false;
  if (rowCount * columnCount > MAX_CELL_RANGE_TRANSACTION_CELLS) return false;
  return (
    target.row + rowCount <= snapshot.rows.length &&
    target.column + columnCount <= snapshot.columns.length
  );
}

export function copySelection(
  snapshot: CellRangeSnapshot,
  valueFor: (cell: CellRangeAddress) => string | undefined,
): ControllerResult<string> {
  const selection = snapshot.selection;
  if (selection === null) return failure(invalidInput("cell-range.copy", "empty", "a selection"));
  const total = selection.rowCount * selection.columnCount;
  if (total > MAX_CELL_RANGE_TRANSACTION_CELLS) {
    return failure(invalidInput("cell-range.copy", "too large", "a bounded selection"));
  }
  const lines: string[] = [];
  for (let row = selection.bounds.startRow; row <= selection.bounds.endRow; row += 1) {
    const cells: string[] = [];
    for (
      let column = selection.bounds.startColumn;
      column <= selection.bounds.endColumn;
      column += 1
    ) {
      const rowItem = snapshot.rows[row];
      const columnItem = snapshot.columns[column];
      if (rowItem === undefined || columnItem === undefined) {
        return failure(invalidInput("cell-range.copy", "outside grid", "a bounded selection"));
      }
      cells.push(valueFor({ rowId: rowItem.id, columnId: columnItem.id }) ?? "");
    }
    lines.push(cells.join("\t"));
  }
  const result = lines.join("\n");
  if (utf8Bytes(result) > MAX_CELL_RANGE_PASTE_BYTES) {
    return failure(invalidInput("cell-range.copy", "too large", "bounded clipboard text"));
  }
  return success(result);
}

export function indexAxis(
  items: readonly CellRangeAxisItem[],
  name: string,
): ReadonlyMap<string, number> {
  const indexes = new Map<string, number>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) throw new ControllerInputError(`${name} identity is missing`);
    indexes.set(item.id, index);
  }
  return indexes;
}

export function validateOptionalCallback<Value extends (...args: never[]) => unknown>(
  callback: Value | undefined,
  name: string,
): Value | undefined {
  if (callback !== undefined && typeof callback !== "function") {
    throw new ControllerInputError(`${name} must be a function`);
  }
  return callback;
}

export function normalizeValues(
  values: readonly CellRangeValue[] | undefined,
  rowIndexes: ReadonlyMap<string, number>,
  columnIndexes: ReadonlyMap<string, number>,
): readonly (readonly [string, string])[] {
  if (values === undefined) return Object.freeze([]);
  if (values.length > MAX_CELL_RANGE_TRANSACTION_CELLS) {
    throw new ControllerInputError("values exceed the bounded cell cache");
  }
  const normalized: Array<readonly [string, string]> = [];
  const seen = new Set<string>();
  for (const entry of values) {
    if (
      !isAddress(entry.cell) ||
      !rowIndexes.has(entry.cell.rowId) ||
      !columnIndexes.has(entry.cell.columnId)
    ) {
      throw new ControllerInputError("values must address known cells");
    }
    if (!validValue(entry.value))
      throw new ControllerInputError("cell values must be bounded text");
    const key = addressKey(entry.cell);
    if (seen.has(key)) throw new ControllerInputError("cell values must be unique");
    seen.add(key);
    normalized.push([key, entry.value]);
  }
  return Object.freeze(normalized);
}

export function initialSelection(
  requestedSelection: CellRangeControllerOptions["selection"],
  requestedActive: CellRangeAddress | undefined,
  rows: readonly CellRangeRow[],
  columns: readonly CellRangeColumn[],
  isCellDisabled: ((cell: CellRangeAddress) => boolean) | undefined,
  rowIndexes: ReadonlyMap<string, number>,
  columnIndexes: ReadonlyMap<string, number>,
): CellRangeSelection | null {
  const requested =
    requestedSelection ??
    (requestedActive === undefined
      ? undefined
      : {
          anchor: requestedActive,
          extent: requestedActive,
        });
  if (requested !== undefined) {
    const selection = makeSelection(requested.anchor, requested.extent, rowIndexes, columnIndexes);
    if (
      selection !== null &&
      !selectionCellDisabled(selection.extent, rows, columns, isCellDisabled)
    ) {
      return selection;
    }
  }
  for (let row = 0; row < rows.length; row += 1) {
    const rowItem = rows[row];
    if (rowItem === undefined || rowItem.disabled === true) continue;
    for (let column = 0; column < columns.length; column += 1) {
      const columnItem = columns[column];
      if (columnItem === undefined || columnItem.disabled === true) continue;
      const cell = { rowId: rowItem.id, columnId: columnItem.id };
      if (!selectionCellDisabled(cell, rows, columns, isCellDisabled)) {
        return makeSelection(cell, cell, rowIndexes, columnIndexes);
      }
    }
  }
  return null;
}

export function selectionCellDisabled(
  cell: CellRangeAddress,
  rows: readonly CellRangeRow[],
  columns: readonly CellRangeColumn[],
  isCellDisabled: ((cell: CellRangeAddress) => boolean) | undefined,
): boolean {
  const row = rows.find((candidate) => candidate.id === cell.rowId);
  const column = columns.find((candidate) => candidate.id === cell.columnId);
  if (row?.disabled === true || column?.disabled === true) return true;
  if (isCellDisabled === undefined) return false;
  try {
    return isCellDisabled(freezeAddress(cell));
  } catch (cause: unknown) {
    void describeCause(cause);
    return true;
  }
}

export function makeSelection(
  anchor: CellRangeAddress,
  extent: CellRangeAddress,
  rowIndexes: ReadonlyMap<string, number>,
  columnIndexes: ReadonlyMap<string, number>,
): CellRangeSelection | null {
  const anchorRow = rowIndexes.get(anchor.rowId);
  const extentRow = rowIndexes.get(extent.rowId);
  const anchorColumn = columnIndexes.get(anchor.columnId);
  const extentColumn = columnIndexes.get(extent.columnId);
  if (
    anchorRow === undefined ||
    extentRow === undefined ||
    anchorColumn === undefined ||
    extentColumn === undefined
  ) {
    return null;
  }
  const selection = {
    anchor: freezeAddress(anchor),
    extent: freezeAddress(extent),
    bounds: Object.freeze({
      startRow: Math.min(anchorRow, extentRow),
      endRow: Math.max(anchorRow, extentRow),
      startColumn: Math.min(anchorColumn, extentColumn),
      endColumn: Math.max(anchorColumn, extentColumn),
    }),
    rowCount: Math.abs(extentRow - anchorRow) + 1,
    columnCount: Math.abs(extentColumn - anchorColumn) + 1,
  };
  return Object.freeze(selection);
}

export function normalizeViewport(
  input: CellRangeViewportInput | undefined,
  rowTotal: number,
  columnTotal: number,
): CellRangeViewport {
  const source = input ?? {};
  const rowCount = positiveBounded(
    source.rowCount ?? source.height ?? Math.max(1, Math.min(24, rowTotal || 1)),
    "rowCount",
  );
  const columnCount = positiveBounded(
    source.columnCount ?? source.width ?? Math.max(1, Math.min(16, columnTotal || 1)),
    "columnCount",
  );
  const rowOffset = nonNegativeInteger(source.rowOffset ?? source.offsetRow ?? 0, "rowOffset");
  const columnOffset = nonNegativeInteger(
    source.columnOffset ?? source.offsetColumn ?? 0,
    "columnOffset",
  );
  return Object.freeze({
    rowOffset: safeOffset(rowOffset, rowTotal - rowCount),
    columnOffset: safeOffset(columnOffset, columnTotal - columnCount),
    rowCount: Math.min(rowCount, Math.max(1, rowTotal || 1)),
    columnCount: Math.min(columnCount, Math.max(1, columnTotal || 1)),
  });
}

export function ensureVisible(
  viewport: CellRangeViewport,
  cell: CellRangeAddress | undefined,
  rows: readonly CellRangeRow[],
  columns: readonly CellRangeColumn[],
  isCellDisabled: ((cell: CellRangeAddress) => boolean) | undefined,
): CellRangeViewport {
  if (cell === undefined) return viewport;
  const row = rows.findIndex((candidate) => candidate.id === cell.rowId);
  const column = columns.findIndex((candidate) => candidate.id === cell.columnId);
  if (row < 0 || column < 0) return viewport;
  const rowOffset = revealOffset(row, viewport.rowOffset, viewport.rowCount, rows.length);
  const columnOffset = revealOffset(
    column,
    viewport.columnOffset,
    viewport.columnCount,
    columns.length,
  );
  void isCellDisabled;
  return Object.freeze({ ...viewport, rowOffset, columnOffset });
}

export function revealOffset(index: number, offset: number, size: number, total: number): number {
  if (index < offset) return index;
  if (index >= offset + size) return Math.min(Math.max(0, total - size), index - size + 1);
  return offset;
}

export function safeOffset(value: number, maximum: number): number {
  return Math.max(0, Math.min(Math.max(0, maximum), value));
}

export function positiveBounded(value: number, name: string): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_CELL_RANGE_AXIS_ITEMS) {
    throw new ControllerInputError(`${name} must be a positive bounded integer`);
  }
  return value;
}

export function nonNegativeInteger(value: number, name: string): number {
  if (!isFiniteInteger(value) || value < 0 || value > MAX_CELL_RANGE_AXIS_ITEMS) {
    throw new ControllerInputError(`${name} must be a bounded non-negative integer`);
  }
  return value;
}

export function isAddress(value: unknown): value is CellRangeAddress {
  if (!isRecord(value)) return false;
  const candidate = value;
  return (
    typeof candidate.rowId === "string" &&
    candidate.rowId.length > 0 &&
    candidate.rowId.length <= 256 &&
    typeof candidate.columnId === "string" &&
    candidate.columnId.length > 0 &&
    candidate.columnId.length <= 256
  );
}

export function freezeAddress(cell: CellRangeAddress): CellRangeAddress {
  return Object.freeze({ rowId: cell.rowId, columnId: cell.columnId });
}

export function sameAddress(left: CellRangeAddress, right: CellRangeAddress): boolean {
  return left.rowId === right.rowId && left.columnId === right.columnId;
}

export function addressKey(cell: CellRangeAddress): string {
  return JSON.stringify([cell.rowId, cell.columnId]);
}

export function validValue(value: string): boolean {
  return typeof value === "string" && value.length <= MAX_CELL_RANGE_VALUE_LENGTH;
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export type PasteMatrixResult = ControllerResult<readonly (readonly string[])[]>;

export function parsePaste(text: string): PasteMatrixResult {
  if (typeof text !== "string" || utf8Bytes(text) > MAX_CELL_RANGE_PASTE_BYTES) {
    return failure(invalidInput("cell-range.paste", "too large", "bounded UTF-8 clipboard text"));
  }
  const normalized = text.replace(/\r\n?/gu, "\n");
  const rawRows = normalized.split("\n");
  if (rawRows.at(-1) === "" && rawRows.length > 1) rawRows.pop();
  if (rawRows.length < 1 || rawRows.length > MAX_CELL_RANGE_PASTE_AXIS) {
    return failure(invalidInput("cell-range.paste", "too many rows", "a bounded matrix"));
  }
  const rows: string[][] = [];
  let width = 0;
  for (const rawRow of rawRows) {
    const values = rawRow.split("\t");
    if (values.length > MAX_CELL_RANGE_PASTE_AXIS || values.some((value) => !validValue(value))) {
      return failure(invalidInput("cell-range.paste", "invalid cell", "bounded text cells"));
    }
    width = Math.max(width, values.length);
    rows.push(values);
  }
  if (width < 1 || rows.length * width > MAX_CELL_RANGE_TRANSACTION_CELLS) {
    return failure(invalidInput("cell-range.paste", "too many cells", "a bounded matrix"));
  }
  return success(Object.freeze(rows.map((row) => Object.freeze([...row]))));
}

export function findMovedCell(
  row: number,
  column: number,
  rowDelta: number,
  columnDelta: number,
  rows: readonly CellRangeRow[],
  columns: readonly CellRangeColumn[],
  disabled: (row: number, column: number, cell: CellRangeAddress) => boolean,
): CellRangeAddress | null {
  let nextRow = row;
  let nextColumn = column;
  if (rowDelta !== 0) {
    const direction = Math.sign(rowDelta);
    for (let step = 0; step < Math.abs(rowDelta); step += 1) {
      const candidate = nextRow + direction;
      if (candidate < 0 || candidate >= rows.length) break;
      nextRow = candidate;
      while (nextRow >= 0 && nextRow < rows.length) {
        const rowItem = rows[nextRow];
        const columnItem = columns[nextColumn];
        if (
          rowItem !== undefined &&
          columnItem !== undefined &&
          !disabled(nextRow, nextColumn, {
            rowId: rowItem.id,
            columnId: columnItem.id,
          })
        )
          break;
        nextRow += direction;
      }
      if (nextRow < 0 || nextRow >= rows.length) break;
    }
  }
  if (columnDelta !== 0) {
    const direction = Math.sign(columnDelta);
    for (let step = 0; step < Math.abs(columnDelta); step += 1) {
      const candidate = nextColumn + direction;
      if (candidate < 0 || candidate >= columns.length) break;
      nextColumn = candidate;
      while (nextColumn >= 0 && nextColumn < columns.length) {
        const rowItem = rows[nextRow];
        const columnItem = columns[nextColumn];
        if (
          rowItem !== undefined &&
          columnItem !== undefined &&
          !disabled(nextRow, nextColumn, {
            rowId: rowItem.id,
            columnId: columnItem.id,
          })
        )
          break;
        nextColumn += direction;
      }
      if (nextColumn < 0 || nextColumn >= columns.length) break;
    }
  }
  const rowItem = rows[nextRow];
  const columnItem = columns[nextColumn];
  if (rowItem === undefined || columnItem === undefined) return null;
  const cell = freezeAddress({ rowId: rowItem.id, columnId: columnItem.id });
  return disabled(nextRow, nextColumn, cell) ? null : cell;
}

export function summary(
  active: CellRangeAddress | null | undefined,
  selection: CellRangeSelection | null | undefined,
  edit: CellRangeEditSnapshot | null | undefined,
): string {
  if (active === null || active === undefined) return "no enabled cells";
  const activeLabel = `active ${active.rowId}/${active.columnId}`;
  if (edit !== null && edit !== undefined) return `${activeLabel}, editing`;
  if (selection === null || selection === undefined) return activeLabel;
  return `${activeLabel}, selected ${String(selection.rowCount)}x${String(selection.columnCount)}`;
}

export function isCellRangeOperation(
  value: ControllerInput | CellRangeOperation,
): value is CellRangeOperation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const kind = (value as { readonly kind?: unknown }).kind;
  return (
    kind === "move" ||
    kind === "select" ||
    kind === "scroll" ||
    kind === "resize" ||
    kind === "begin-edit" ||
    kind === "update-edit" ||
    kind === "commit-edit" ||
    kind === "cancel-edit" ||
    kind === "paste" ||
    kind === "copy"
  );
}

export function operationForControllerInput(
  input: ControllerInput,
  snapshot: CellRangeSnapshot,
): ControllerResult<CellRangeOperation> {
  if (input.kind === "keyboard") return keyboardOperation(input.key, input.modifiers, snapshot);
  if (input.kind === "pointer") {
    if (input.gesture === "activate") {
      const rowIndex = input.row;
      const columnIndex = input.column;
      if (
        rowIndex === undefined ||
        columnIndex === undefined ||
        !isFiniteInteger(rowIndex) ||
        !isFiniteInteger(columnIndex) ||
        rowIndex < 0 ||
        columnIndex < 0 ||
        rowIndex >= snapshot.viewport.rowCount ||
        columnIndex >= snapshot.viewport.columnCount
      ) {
        return failure(
          invalidInput(
            "cell-range.pointer",
            "outside visible cell range",
            "integer coordinates inside the visible viewport",
          ),
        );
      }
      const logicalRowIndex = snapshot.viewport.rowOffset + rowIndex;
      const logicalColumnIndex = snapshot.viewport.columnOffset + columnIndex;
      const row = snapshot.rows[logicalRowIndex];
      const column = snapshot.columns[logicalColumnIndex];
      if (row === undefined || column === undefined) {
        return failure(
          invalidInput("cell-range.pointer", "outside grid", "a visible logical cell"),
        );
      }
      return success({
        kind: "select",
        cell: { rowId: row.id, columnId: column.id },
        extend: input.modifiers?.includes("shift"),
      });
    }
    if (input.gesture === "scroll") {
      const rowDelta = input.delta ?? 0;
      const columnDelta = input.deltaColumn ?? 0;
      if (
        !isFiniteInteger(rowDelta) ||
        !isFiniteInteger(columnDelta) ||
        (rowDelta === 0 && columnDelta === 0)
      ) {
        return failure(
          invalidInput("cell-range.pointer", "missing scroll delta", "a non-zero integer delta"),
        );
      }
      return success({ kind: "scroll", rowDelta, columnDelta });
    }
    return failure(invalidInput("cell-range.pointer", input.gesture, "activate or scroll"));
  }
  return commandOperation(input.commandId, input.index, input.amount, input.text, snapshot);
}

export function keyboardOperation(
  key: string,
  modifiers: readonly string[] | undefined,
  snapshot: CellRangeSnapshot,
): ControllerResult<CellRangeOperation> {
  const shift = modifiers?.includes("shift") === true;
  const control = modifiers?.includes("control") === true;
  if (control && key === "Home") {
    return success({
      kind: "select",
      cell: { rowId: snapshot.rows[0]?.id ?? "", columnId: snapshot.columns[0]?.id ?? "" },
    });
  }
  if (control && key === "End") {
    return success({
      kind: "select",
      cell: {
        rowId: snapshot.rows.at(-1)?.id ?? "",
        columnId: snapshot.columns.at(-1)?.id ?? "",
      },
    });
  }
  if (key === "ArrowUp")
    return success({ kind: "move", rowDelta: -1, columnDelta: 0, extend: shift });
  if (key === "ArrowDown")
    return success({ kind: "move", rowDelta: 1, columnDelta: 0, extend: shift });
  if (key === "ArrowLeft")
    return success({ kind: "move", rowDelta: 0, columnDelta: -1, extend: shift });
  if (key === "ArrowRight")
    return success({ kind: "move", rowDelta: 0, columnDelta: 1, extend: shift });
  if (key === "Tab") {
    return success({ kind: "move", rowDelta: 0, columnDelta: shift ? -1 : 1, extend: false });
  }
  if (key === "PageUp")
    return success({ kind: "scroll", rowDelta: -snapshot.viewport.rowCount, columnDelta: 0 });
  if (key === "PageDown")
    return success({ kind: "scroll", rowDelta: snapshot.viewport.rowCount, columnDelta: 0 });
  if (key === "Home")
    return success({
      kind: "move",
      rowDelta: 0,
      columnDelta: -MAX_CELL_RANGE_AXIS_ITEMS,
      extend: shift,
    });
  if (key === "End")
    return success({
      kind: "move",
      rowDelta: 0,
      columnDelta: MAX_CELL_RANGE_AXIS_ITEMS,
      extend: shift,
    });
  if (key === "Enter" || key === "F2") {
    return snapshot.edit === null
      ? success({ kind: "begin-edit" })
      : success({ kind: "commit-edit" });
  }
  if (key === "Escape") {
    return snapshot.edit === null
      ? failure(invalidInput("cell-range.keyboard", key, "a navigation or edit key"))
      : success({ kind: "cancel-edit" });
  }
  return failure(invalidInput("cell-range.keyboard", key, "a supported cell-range key"));
}

export function commandOperation(
  commandId: string,
  index: number | undefined,
  amount: number | undefined,
  text: string | undefined,
  snapshot: CellRangeSnapshot,
): ControllerResult<CellRangeOperation> {
  switch (commandId) {
    case "cell-range.move":
    case "cell.move":
      return success({ kind: "move", rowDelta: amount ?? 0, columnDelta: 0 });
    case "cell-range.move-column":
    case "cell.move-column":
      return success({ kind: "move", rowDelta: 0, columnDelta: amount ?? 0 });
    case "cell-range.select":
    case "cell.select": {
      const row = index === undefined ? undefined : snapshot.rows[index];
      const column = amount === undefined ? undefined : snapshot.columns[amount];
      if (row === undefined || column === undefined) {
        return failure(invalidInput("cell-range.command", commandId, "row index and column index"));
      }
      return success({ kind: "select", cell: { rowId: row.id, columnId: column.id } });
    }
    case "cell-range.scroll":
    case "cell.scroll":
      return success({ kind: "scroll", rowDelta: amount ?? 0, columnDelta: 0 });
    case "cell-range.edit.begin":
    case "cell.edit.begin":
      return success({ kind: "begin-edit", value: text });
    case "cell-range.edit.update":
    case "cell.edit.update":
      return text === undefined
        ? failure(invalidInput("cell-range.command", commandId, "text"))
        : success({ kind: "update-edit", value: text });
    case "cell-range.edit.commit":
    case "cell.edit.commit":
      return success({ kind: "commit-edit" });
    case "cell-range.edit.cancel":
    case "cell.edit.cancel":
      return success({ kind: "cancel-edit" });
    case "cell-range.paste":
    case "cell.paste":
      return text === undefined
        ? failure(invalidInput("cell-range.command", commandId, "bounded text"))
        : success({ kind: "paste", text });
    case "cell-range.copy":
    case "cell.copy":
      return success({ kind: "copy" });
    default:
      return failure(invalidInput("cell-range.command", commandId, "a cell-range command"));
  }
}

export function commandForOperation(operation: CellRangeOperation): string {
  switch (operation.kind) {
    case "move":
      return "cell-range.move";
    case "select":
      return "cell-range.select";
    case "scroll":
      return "cell-range.scroll";
    case "resize":
      return "cell-range.resize";
    case "begin-edit":
      return "cell-range.edit.begin";
    case "update-edit":
      return "cell-range.edit.update";
    case "commit-edit":
      return "cell-range.edit.commit";
    case "cancel-edit":
      return "cell-range.edit.cancel";
    case "paste":
      return "cell-range.paste";
    case "copy":
      return "cell-range.copy";
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
