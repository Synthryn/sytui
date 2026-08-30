import {
  ControllerBase,
  describeCause,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import {
  addressKey,
  buildPasteChanges,
  commandForOperation,
  copySelection,
  ensureVisible,
  findMovedCell,
  freezeAddress,
  indexAxis,
  initialSelection,
  isAddress,
  isCellRangeOperation,
  makeSelection,
  normalizeAxis,
  normalizeValues,
  normalizeViewport,
  operationForControllerInput,
  parsePaste,
  sameAddress,
  safeOffset,
  summary,
  validValue,
  validateOptionalCallback,
} from "./cell-range-helpers.ts";
import {
  MAX_CELL_RANGE_TRANSACTION_CELLS,
  MAX_CELL_RANGE_VALUE_LENGTH,
} from "./cell-range-limits.ts";

export {
  MAX_CELL_RANGE_AXIS_ITEMS,
  MAX_CELL_RANGE_PASTE_AXIS,
  MAX_CELL_RANGE_PASTE_BYTES,
  MAX_CELL_RANGE_TRANSACTION_CELLS,
  MAX_CELL_RANGE_VALUE_LENGTH,
} from "./cell-range-limits.ts";

/** A stable, renderer-neutral row or column identity. */
export interface CellRangeAxisItem {
  readonly id: string;
  readonly label?: string;
  readonly disabled?: boolean;
}

/** A row identity accepted by {@link CellRangeController}. */
export type CellRangeRow = CellRangeAxisItem;
/** A column identity accepted by {@link CellRangeController}. */
export type CellRangeColumn = CellRangeAxisItem;
/** A convenient input form for axis definitions. */
export type CellRangeAxisInput = CellRangeAxisItem | string;

/** A stable logical cell address. It never contains a scene or node ID. */
export interface CellRangeAddress {
  readonly rowId: string;
  readonly columnId: string;
}

/** A bounded rectangular range expressed as inclusive axis indexes. */
export interface CellRangeBounds {
  readonly startRow: number;
  readonly endRow: number;
  readonly startColumn: number;
  readonly endColumn: number;
}

/** The anchor, extent, and dimensions of the current rectangular selection. */
export interface CellRangeSelection {
  readonly anchor: CellRangeAddress;
  readonly extent: CellRangeAddress;
  readonly bounds: CellRangeBounds;
  readonly rowCount: number;
  readonly columnCount: number;
}

/** Logical viewport ownership for both axes of a dense grid. */
export interface CellRangeViewport {
  readonly rowOffset: number;
  readonly columnOffset: number;
  readonly rowCount: number;
  readonly columnCount: number;
}

/** Viewport dimensions and offsets accepted by resize and construction. */
export interface CellRangeViewportInput {
  readonly rowOffset?: number;
  readonly columnOffset?: number;
  readonly rowCount?: number;
  readonly columnCount?: number;
  readonly offsetRow?: number;
  readonly offsetColumn?: number;
  readonly height?: number;
  readonly width?: number;
}

/** A value supplied to or retained by the optional controller value cache. */
export interface CellRangeValue {
  readonly cell: CellRangeAddress;
  readonly value: string;
}

/** One validated change in an edit or paste transaction. */
export interface CellRangeChange extends CellRangeValue {
  readonly previousValue: string;
}

/** A complete, all-or-none edit transaction delivered to the application. */
export interface CellRangeTransaction {
  readonly source: "edit" | "paste";
  readonly changes: readonly CellRangeChange[];
}

/** Retained editing state for the active logical cell. */
export interface CellRangeEditSnapshot {
  readonly cell: CellRangeAddress;
  readonly value: string;
  readonly originalValue: string;
  readonly dirty: boolean;
}

/** Immutable state exposed by a cell-range controller. */
export interface CellRangeSnapshot extends ControllerSnapshot {
  readonly kind: "cell-range";
  readonly rows: readonly CellRangeRow[];
  readonly columns: readonly CellRangeColumn[];
  readonly activeCell: CellRangeAddress | null;
  readonly anchorCell: CellRangeAddress | null;
  readonly extentCell: CellRangeAddress | null;
  readonly selection: CellRangeSelection | null;
  /** Alias for consumers that use range terminology. */
  readonly range: CellRangeSelection | null;
  readonly viewport: CellRangeViewport;
  readonly edit: CellRangeEditSnapshot | null;
  /** Alias useful to accessibility and diagnostics consumers. */
  readonly editing: CellRangeEditSnapshot | null;
  readonly editStatus: "idle" | "editing";
  readonly accessibleSummary: string;
}

/** An explicit, discriminated operation that can be shared by input routes. */
export type CellRangeOperation =
  | Readonly<{
      readonly kind: "move";
      readonly rowDelta: number;
      readonly columnDelta: number;
      readonly extend?: boolean;
    }>
  | Readonly<{
      readonly kind: "select";
      readonly cell: CellRangeAddress;
      readonly extend?: boolean;
    }>
  | Readonly<{
      readonly kind: "scroll";
      readonly rowDelta: number;
      readonly columnDelta: number;
    }>
  | Readonly<{
      readonly kind: "resize";
      readonly viewport: CellRangeViewportInput;
    }>
  | Readonly<{
      readonly kind: "begin-edit";
      readonly cell?: CellRangeAddress;
      readonly value?: string;
    }>
  | Readonly<{ readonly kind: "update-edit"; readonly value: string }>
  | Readonly<{ readonly kind: "commit-edit" }>
  | Readonly<{ readonly kind: "cancel-edit" }>
  | Readonly<{ readonly kind: "paste"; readonly text: string }>
  | Readonly<{ readonly kind: "copy" }>;

/** Optional application-owned value and transaction boundaries. */
export interface CellRangeControllerOptions {
  readonly rows: readonly CellRangeAxisInput[];
  readonly columns: readonly CellRangeAxisInput[];
  readonly viewport?: CellRangeViewportInput;
  readonly activeCell?: CellRangeAddress;
  /** Alias for callers that name initial state explicitly. */
  readonly initialActiveCell?: CellRangeAddress;
  readonly selection?: Readonly<{
    readonly anchor: CellRangeAddress;
    readonly extent: CellRangeAddress;
  }>;
  readonly initialSelection?: Readonly<{
    readonly anchor: CellRangeAddress;
    readonly extent: CellRangeAddress;
  }>;
  readonly values?: readonly CellRangeValue[];
  /** Read values for copy/edit when the caller does not provide a cache. */
  readonly getCellValue?: (cell: CellRangeAddress) => string | undefined;
  /** Disable individual cells in addition to disabled rows and columns. */
  readonly isCellDisabled?: (cell: CellRangeAddress) => boolean;
  /** Called only after a complete transaction has passed all validation. */
  readonly onCommit?: (transaction: CellRangeTransaction) => unknown;
}

/** A bounded semantic controller for spreadsheet-like and inspector grids. */
export class CellRangeController extends ControllerBase<CellRangeSnapshot> {
  readonly #rowIndexes: ReadonlyMap<string, number>;
  readonly #columnIndexes: ReadonlyMap<string, number>;
  readonly #isCellDisabled: ((cell: CellRangeAddress) => boolean) | undefined;
  readonly #getCellValue: ((cell: CellRangeAddress) => string | undefined) | undefined;
  readonly #onCommit: ((transaction: CellRangeTransaction) => unknown) | undefined;
  readonly #values = new Map<string, string>();

  constructor(options: CellRangeControllerOptions) {
    const rows = normalizeAxis(options.rows, "rows");
    const columns = normalizeAxis(options.columns, "columns");
    const rowIndexes = indexAxis(rows, "rows");
    const columnIndexes = indexAxis(columns, "columns");
    const isCellDisabled = validateOptionalCallback(options.isCellDisabled, "isCellDisabled");
    const getCellValue = validateOptionalCallback(options.getCellValue, "getCellValue");
    const onCommit = validateOptionalCallback(options.onCommit, "onCommit");
    const viewport = normalizeViewport(options.viewport, rows.length, columns.length);
    const requestedSelection = options.selection ?? options.initialSelection;
    const requestedActive = options.activeCell ?? options.initialActiveCell;
    const selected = initialSelection(
      requestedSelection,
      requestedActive,
      rows,
      columns,
      isCellDisabled,
      rowIndexes,
      columnIndexes,
    );
    const values = normalizeValues(options.values, rowIndexes, columnIndexes);
    super(
      Object.freeze({
        kind: "cell-range" as const,
        revision: 0n,
        status: "active" as const,
        rows,
        columns,
        activeCell: selected?.extent ?? null,
        anchorCell: selected?.anchor ?? null,
        extentCell: selected?.extent ?? null,
        selection: selected,
        range: selected,
        viewport: ensureVisible(viewport, selected?.extent, rows, columns, isCellDisabled),
        edit: null,
        editing: null,
        editStatus: "idle" as const,
        accessibleSummary: summary(selected?.extent, selected, null),
      }),
    );
    this.#rowIndexes = rowIndexes;
    this.#columnIndexes = columnIndexes;
    this.#isCellDisabled = isCellDisabled;
    this.#getCellValue = getCellValue;
    this.#onCommit = onCommit;
    for (const [key, value] of values) this.#values.set(key, value);
  }

  /** Return true when a logical cell cannot receive focus or mutation. */
  isCellDisabled(cell: CellRangeAddress): boolean {
    const indexes = this.addressIndexes(cell, "cell-range.disabled");
    if (!indexes.ok) return true;
    return this.cellDisabledAt(indexes.value.row, indexes.value.column, cell);
  }

  /** Return true when the cell is inside the current rectangle and enabled. */
  isCellSelected(cell: CellRangeAddress): boolean {
    const indexes = this.addressIndexes(cell, "cell-range.selected");
    if (!indexes.ok || this.snapshot.selection === null) return false;
    if (this.cellDisabledAt(indexes.value.row, indexes.value.column, cell)) return false;
    const bounds = this.snapshot.selection.bounds;
    return (
      indexes.value.row >= bounds.startRow &&
      indexes.value.row <= bounds.endRow &&
      indexes.value.column >= bounds.startColumn &&
      indexes.value.column <= bounds.endColumn
    );
  }

  /** Return true when the cell is the current keyboard/pointer target. */
  isCellActive(cell: CellRangeAddress): boolean {
    return (
      this.snapshot.activeCell?.rowId === cell.rowId &&
      this.snapshot.activeCell?.columnId === cell.columnId
    );
  }

  /** Read a cached or caller-provided value without exposing renderer state. */
  valueFor(cell: CellRangeAddress): string | undefined {
    const indexes = this.addressIndexes(cell, "cell-range.value");
    if (!indexes.ok) return undefined;
    const key = addressKey(cell);
    const cached = this.#values.get(key);
    if (cached !== undefined) return cached;
    if (this.#getCellValue === undefined) return undefined;
    try {
      const value = this.#getCellValue(freezeAddress(cell));
      return typeof value === "string" && value.length <= MAX_CELL_RANGE_VALUE_LENGTH
        ? value
        : undefined;
    } catch (cause: unknown) {
      void cause;
      return undefined;
    }
  }

  /** Return only the bounded visible row identities. */
  visibleRows(): readonly CellRangeRow[] {
    const { rowOffset, rowCount } = this.snapshot.viewport;
    return this.snapshot.rows.slice(rowOffset, rowOffset + rowCount);
  }

  /** Return only the bounded visible column identities. */
  visibleColumns(): readonly CellRangeColumn[] {
    const { columnOffset, columnCount } = this.snapshot.viewport;
    return this.snapshot.columns.slice(columnOffset, columnOffset + columnCount);
  }

  /** Move the active cell and optionally extend the rectangular selection. */
  move(rowDelta: number, columnDelta: number, extend = false): ControllerResult<CellRangeSnapshot> {
    return this.applyMove(rowDelta, columnDelta, extend, "cell-range.move");
  }

  /** Select a logical cell, preserving the anchor when extending. */
  select(cell: CellRangeAddress, extend = false): ControllerResult<CellRangeSnapshot> {
    return this.applySelect(cell, extend, "cell-range.select");
  }

  /** Scroll either axis without changing the active cell or selection. */
  scrollBy(rowDelta: number, columnDelta = 0): ControllerResult<CellRangeSnapshot> {
    return this.applyScroll(rowDelta, columnDelta, "cell-range.scroll");
  }

  /** Set absolute bounded viewport offsets. */
  scrollTo(
    rowOffset: number,
    columnOffset = this.snapshot.viewport.columnOffset,
  ): ControllerResult<CellRangeSnapshot> {
    return this.applyViewport(
      {
        ...this.snapshot.viewport,
        rowOffset,
        columnOffset,
      },
      "cell-range.scroll-to",
    );
  }

  /** Resize the logical viewport while retaining both-axis ownership. */
  resize(viewport: CellRangeViewportInput): ControllerResult<CellRangeSnapshot> {
    return this.applyViewport(viewport, "cell-range.resize");
  }

  /** Begin editing the active cell or a supplied logical address. */
  beginEdit(cell?: CellRangeAddress, value?: string): ControllerResult<CellRangeSnapshot> {
    const target = cell ?? this.snapshot.activeCell;
    if (target === null || target === undefined) {
      return failure(invalidInput("cell-range.edit.begin", "empty", "an enabled cell"));
    }
    const indexes = this.addressIndexes(target, "cell-range.edit.begin");
    if (!indexes.ok) return indexes;
    if (this.cellDisabledAt(indexes.value.row, indexes.value.column, target)) {
      return failure(invalidInput("cell-range.edit.begin", "disabled", "an enabled cell"));
    }
    if (this.snapshot.edit !== null && !sameAddress(this.snapshot.edit.cell, target)) {
      return failure(
        invalidInput("cell-range.edit.begin", "another edit", "commit or cancel the active edit"),
      );
    }
    const initial = value ?? this.valueFor(target) ?? "";
    if (!validValue(initial)) {
      return failure(
        invalidInput(
          "cell-range.edit.begin",
          String(initial.length),
          `text up to ${MAX_CELL_RANGE_VALUE_LENGTH} code units`,
        ),
      );
    }
    const edit: CellRangeEditSnapshot = Object.freeze({
      cell: freezeAddress(target),
      value: initial,
      originalValue: this.valueFor(target) ?? "",
      dirty: initial !== (this.valueFor(target) ?? ""),
    });
    return this.publish({ edit, editing: edit, editStatus: "editing" }, "cell-range.edit.begin");
  }

  /** Replace the bounded draft value of the current edit. */
  updateEdit(value: string): ControllerResult<CellRangeSnapshot> {
    if (this.snapshot.edit === null) {
      return failure(invalidInput("cell-range.edit.update", "idle", "an active edit"));
    }
    if (!validValue(value)) {
      return failure(
        invalidInput(
          "cell-range.edit.update",
          String(value.length),
          `text up to ${MAX_CELL_RANGE_VALUE_LENGTH} code units`,
        ),
      );
    }
    const edit = Object.freeze({
      ...this.snapshot.edit,
      value,
      dirty: value !== this.snapshot.edit.originalValue,
    });
    return this.publish({ edit, editing: edit, editStatus: "editing" }, "cell-range.edit.update");
  }

  /** Commit one edit atomically through the optional application boundary. */
  commitEdit(): ControllerResult<CellRangeSnapshot> {
    const edit = this.snapshot.edit;
    if (edit === null) {
      return failure(invalidInput("cell-range.edit.commit", "idle", "an active edit"));
    }
    const change = this.changeFor(edit.cell, edit.value);
    const committed = this.commitTransaction("edit", [change]);
    if (!committed.ok) return committed;
    this.#values.set(addressKey(edit.cell), edit.value);
    return this.publish(
      { edit: null, editing: null, editStatus: "idle" },
      "cell-range.edit.commit",
    );
  }

  /** Cancel a draft without invoking the application commit callback. */
  cancelEdit(): ControllerResult<CellRangeSnapshot> {
    if (this.snapshot.edit === null) {
      return failure(invalidInput("cell-range.edit.cancel", "idle", "an active edit"));
    }
    return this.publish(
      { edit: null, editing: null, editStatus: "idle" },
      "cell-range.edit.cancel",
    );
  }

  /** Parse and apply a bounded rectangular clipboard transaction. */
  paste(text: string): ControllerResult<CellRangeSnapshot> {
    if (this.snapshot.edit !== null) {
      return failure(
        invalidInput("cell-range.paste", "editing", "commit or cancel the active edit"),
      );
    }
    const matrix = parsePaste(text);
    if (!matrix.ok) return matrix;
    const target = this.pasteTarget();
    if (target === null) {
      return failure(invalidInput("cell-range.paste", "empty", "an enabled active cell"));
    }
    const targetIndexes = this.addressIndexes(target, "cell-range.paste");
    if (!targetIndexes.ok) return targetIndexes;
    const changes = buildPasteChanges(
      matrix.value,
      targetIndexes.value,
      this.snapshot,
      (row, column, cell) => this.cellDisabledAt(row, column, cell),
      (cell, value) => this.changeFor(cell, value),
    );
    if (!changes.ok) return changes;
    const committed = this.commitTransaction("paste", changes.value);
    if (!committed.ok) return committed;
    for (const change of changes.value) this.#values.set(addressKey(change.cell), change.value);
    return this.publish({}, "cell-range.paste");
  }

  /** Return the selected rectangle as bounded tab-separated text. */
  copy(): ControllerResult<string> {
    return copySelection(this.snapshot, (cell) => this.valueFor(cell));
  }

  /** Apply one discriminated operation from any input route. */
  dispatchOperation(
    operation: CellRangeOperation,
  ): ControllerResult<ControllerDispatch<CellRangeSnapshot>> {
    const active = this.active("cell-range.dispatch");
    if (!active.ok) return active;
    const previous = this.snapshot.revision;
    const result = this.applyOperation(operation);
    if (!result.ok) return result;
    return success(
      Object.freeze({
        commandId: commandForOperation(operation),
        changed: result.value.revision !== previous,
        activated: operation.kind === "select" || operation.kind === "begin-edit",
        snapshot: result.value,
      }),
    );
  }

  /** Normalize keyboard, pointer, and command input onto one operation path. */
  dispatch(
    input: ControllerInput | CellRangeOperation,
  ): ControllerResult<ControllerDispatch<CellRangeSnapshot>> {
    const active = this.active("cell-range.dispatch");
    if (!active.ok) return active;
    if (isCellRangeOperation(input)) return this.dispatchOperation(input);
    const operation = operationForControllerInput(input, this.snapshot);
    if (!operation.ok) return operation;
    return this.dispatchOperation(operation.value);
  }

  private applyOperation(operation: CellRangeOperation): ControllerResult<CellRangeSnapshot> {
    switch (operation.kind) {
      case "move":
        return this.applyMove(
          operation.rowDelta,
          operation.columnDelta,
          operation.extend === true,
          "cell-range.move",
        );
      case "select":
        return this.applySelect(operation.cell, operation.extend === true, "cell-range.select");
      case "scroll":
        return this.applyScroll(operation.rowDelta, operation.columnDelta, "cell-range.scroll");
      case "resize":
        return this.applyViewport(operation.viewport, "cell-range.resize");
      case "begin-edit":
        return this.beginEdit(operation.cell, operation.value);
      case "update-edit":
        return this.updateEdit(operation.value);
      case "commit-edit":
        return this.commitEdit();
      case "cancel-edit":
        return this.cancelEdit();
      case "paste":
        return this.paste(operation.text);
      case "copy": {
        const copied = this.copy();
        return copied.ok ? success(this.snapshot) : copied;
      }
    }
  }

  private applyMove(
    rowDelta: number,
    columnDelta: number,
    extend: boolean,
    operation: string,
  ): ControllerResult<CellRangeSnapshot> {
    if (
      !isFiniteInteger(rowDelta) ||
      !isFiniteInteger(columnDelta) ||
      (rowDelta === 0 && columnDelta === 0)
    ) {
      return failure(
        invalidInput(operation, "zero or non-integer delta", "a non-zero integer delta"),
      );
    }
    if (this.snapshot.activeCell === null) {
      return failure(invalidInput(operation, "empty", "an enabled cell"));
    }
    if (this.snapshot.edit !== null) {
      return failure(invalidInput(operation, "editing", "commit or cancel the active edit"));
    }
    const current = this.addressIndexes(this.snapshot.activeCell, operation);
    if (!current.ok) return current;
    const target = findMovedCell(
      current.value.row,
      current.value.column,
      rowDelta,
      columnDelta,
      this.snapshot.rows,
      this.snapshot.columns,
      (row, column, cell) => this.cellDisabledAt(row, column, cell),
    );
    if (target === null)
      return failure(invalidInput(operation, "blocked", "an enabled target cell"));
    return this.setSelection(target, extend, operation);
  }

  private applySelect(
    cell: CellRangeAddress,
    extend: boolean,
    operation: string,
  ): ControllerResult<CellRangeSnapshot> {
    const indexes = this.addressIndexes(cell, operation);
    if (!indexes.ok) return indexes;
    if (this.cellDisabledAt(indexes.value.row, indexes.value.column, cell)) {
      return failure(invalidInput(operation, "disabled", "an enabled cell"));
    }
    if (this.snapshot.edit !== null && !sameAddress(this.snapshot.edit.cell, cell)) {
      return failure(invalidInput(operation, "editing", "commit or cancel the active edit"));
    }
    return this.setSelection(freezeAddress(cell), extend, operation);
  }

  private setSelection(
    cell: CellRangeAddress,
    extend: boolean,
    operation: string,
  ): ControllerResult<CellRangeSnapshot> {
    const anchor = extend ? (this.snapshot.anchorCell ?? cell) : cell;
    const selection = makeSelection(anchor, cell, this.#rowIndexes, this.#columnIndexes);
    if (selection === null) {
      return failure(invalidInput(operation, "invalid", "known row and column identities"));
    }
    const viewport = ensureVisible(
      this.snapshot.viewport,
      cell,
      this.snapshot.rows,
      this.snapshot.columns,
      this.#isCellDisabled,
    );
    return this.publish(
      {
        activeCell: cell,
        anchorCell: selection.anchor,
        extentCell: selection.extent,
        selection,
        range: selection,
        viewport,
      },
      operation,
    );
  }

  private applyScroll(
    rowDelta: number,
    columnDelta: number,
    operation: string,
  ): ControllerResult<CellRangeSnapshot> {
    if (!isFiniteInteger(rowDelta) || !isFiniteInteger(columnDelta)) {
      return failure(invalidInput(operation, "non-integer delta", "integer axis deltas"));
    }
    if (rowDelta === 0 && columnDelta === 0) {
      return failure(invalidInput(operation, "zero", "a non-zero axis delta"));
    }
    const viewport = this.snapshot.viewport;
    const rowOffset = safeOffset(
      viewport.rowOffset + rowDelta,
      this.snapshot.rows.length - viewport.rowCount,
    );
    const columnOffset = safeOffset(
      viewport.columnOffset + columnDelta,
      this.snapshot.columns.length - viewport.columnCount,
    );
    return this.applyViewport({ ...viewport, rowOffset, columnOffset }, operation);
  }

  private applyViewport(
    input: CellRangeViewportInput,
    operation: string,
  ): ControllerResult<CellRangeSnapshot> {
    let viewport: CellRangeViewport;
    try {
      viewport = normalizeViewport(
        {
          ...input,
          rowOffset: input.rowOffset ?? input.offsetRow ?? this.snapshot.viewport.rowOffset,
          columnOffset:
            input.columnOffset ?? input.offsetColumn ?? this.snapshot.viewport.columnOffset,
          rowCount: input.rowCount ?? input.height ?? this.snapshot.viewport.rowCount,
          columnCount: input.columnCount ?? input.width ?? this.snapshot.viewport.columnCount,
        },
        this.snapshot.rows.length,
        this.snapshot.columns.length,
      );
    } catch (cause: unknown) {
      return failure(invalidInput(operation, describeCause(cause), "a positive bounded viewport"));
    }
    return this.publish({ viewport }, operation);
  }

  private publish(
    patch: Readonly<
      Partial<
        Pick<
          CellRangeSnapshot,
          | "activeCell"
          | "anchorCell"
          | "extentCell"
          | "selection"
          | "range"
          | "viewport"
          | "edit"
          | "editing"
          | "editStatus"
        >
      >
    >,
    operation: string,
  ): ControllerResult<CellRangeSnapshot> {
    const activeCell = patch.activeCell === undefined ? this.snapshot.activeCell : patch.activeCell;
    const selection = patch.selection === undefined ? this.snapshot.selection : patch.selection;
    const edit = patch.edit === undefined ? this.snapshot.edit : patch.edit;
    const next = Object.freeze({
      ...this.snapshot,
      ...patch,
      revision: this.nextRevision(),
      accessibleSummary: summary(activeCell, selection, edit),
    });
    const committed = this.commit(next);
    if (!committed.ok) return committed;
    void operation;
    return committed;
  }

  private commitTransaction(
    source: CellRangeTransaction["source"],
    changes: readonly CellRangeChange[],
  ): ControllerResult<true> {
    if (changes.length === 0 || changes.length > MAX_CELL_RANGE_TRANSACTION_CELLS) {
      return failure(
        invalidInput(`cell-range.${source}`, "empty or too large", "a bounded transaction"),
      );
    }
    const transaction: CellRangeTransaction = Object.freeze({
      source,
      changes: Object.freeze(changes.map((change) => Object.freeze({ ...change }))),
    });
    if (this.#onCommit === undefined) return success(true);
    try {
      const accepted = this.#onCommit(transaction);
      if (accepted === false) {
        return failure(invalidInput(`cell-range.${source}`, "rejected", "an accepted transaction"));
      }
      return success(true);
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          `cell-range.${source}`,
          describeCause(cause),
          "a non-throwing commit callback",
        ),
      );
    }
  }

  private changeFor(cell: CellRangeAddress, value: string): CellRangeChange {
    return Object.freeze({
      cell: freezeAddress(cell),
      value,
      previousValue: this.valueFor(cell) ?? "",
    });
  }

  private pasteTarget(): CellRangeAddress | null {
    const selection = this.snapshot.selection;
    if (selection === null) return this.snapshot.activeCell;
    const row = this.snapshot.rows[selection.bounds.startRow];
    const column = this.snapshot.columns[selection.bounds.startColumn];
    return row === undefined || column === undefined
      ? null
      : freezeAddress({ rowId: row.id, columnId: column.id });
  }

  private addressIndexes(
    cell: CellRangeAddress,
    operation: string,
  ): ControllerResult<{ readonly row: number; readonly column: number }> {
    if (!isAddress(cell)) {
      return failure(invalidInput(operation, "malformed", "a logical rowId and columnId"));
    }
    const row = this.#rowIndexes.get(cell.rowId);
    const column = this.#columnIndexes.get(cell.columnId);
    if (row === undefined || column === undefined) {
      return failure(invalidInput(operation, "unknown identity", "known row and column IDs"));
    }
    return success({ row, column });
  }

  private cellDisabledAt(row: number, column: number, cell: CellRangeAddress): boolean {
    if (
      this.snapshot.rows[row]?.disabled === true ||
      this.snapshot.columns[column]?.disabled === true
    ) {
      return true;
    }
    if (this.#isCellDisabled === undefined) return false;
    try {
      return this.#isCellDisabled(freezeAddress(cell));
    } catch (cause: unknown) {
      void describeCause(cause);
      return true;
    }
  }
}
