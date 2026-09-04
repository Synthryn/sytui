import type { UIActionContext, UIStyle } from "@sytui/jsx";
import { graphemeMetrics } from "@sytui/controllers";

import { cells, mergeLayout } from "./component-helpers.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { dataGridCellAt, dataGridCellText } from "./data-grid-helpers.ts";
import type { DataGridColumn, DataGridRow } from "./data-grid-types.ts";

export { DataGridColumnHeader, dataGridColumnIdForAction } from "./data-grid-column-header.ts";
export type { DataGridColumnHeaderProps } from "./data-grid-column-header.ts";

/** A column is either outside scrolling on the left/right or scrollable. */
export type DataGridColumnPin = "left" | "right" | null;
export type DataGridColumnSizing = "fixed" | "flex" | "content";

/**
 * DataGrid column options live here instead of widening the row renderer's
 * contract. Existing DataGridColumn values are valid definitions as-is.
 */
export type DataGridColumnDefinition = Omit<DataGridColumn, "width"> & {
  readonly width?: number | "auto" | "content" | "flex";
  readonly flex?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly visible?: boolean;
  readonly hidden?: boolean;
  readonly pin?: DataGridColumnPin | boolean;
  readonly pinned?: DataGridColumnPin | boolean;
  readonly sticky?: DataGridColumnPin | boolean;
  readonly resizable?: boolean;
  readonly resizeStep?: number;
  readonly resizeCommandId?: string;
};

export interface DataGridColumnStateInput {
  readonly order?: readonly string[];
  readonly columnOrder?: readonly string[];
  readonly visibility?: Readonly<Record<string, boolean>>;
  readonly columnVisibility?: Readonly<Record<string, boolean>>;
  readonly visibleIds?: readonly string[];
  readonly hiddenIds?: readonly string[];
  readonly widths?: Readonly<Record<string, number>>;
  readonly columnWidths?: Readonly<Record<string, number>>;
  readonly pinning?: Readonly<Record<string, DataGridColumnPin | boolean | undefined>>;
  readonly columnPinning?: Readonly<Record<string, DataGridColumnPin | boolean | undefined>>;
}

/** Immutable state keyed by stable column IDs, suitable for controlled props. */
export interface DataGridColumnState {
  readonly kind: "data-grid-column-state";
  readonly order: readonly string[];
  /** Only explicit visibility overrides are retained. */
  readonly visibility: Readonly<Record<string, boolean>>;
  /** Only explicit widths are retained; responsive flex allocation is derived. */
  readonly widths: Readonly<Record<string, number>>;
  /** Only explicit pinning overrides are retained. */
  readonly pinning: Readonly<Record<string, DataGridColumnPin>>;
}

export interface DataGridColumnLayout {
  readonly id: string;
  readonly column: DataGridColumnDefinition;
  readonly sourceIndex: number;
  readonly index: number;
  readonly visible: boolean;
  readonly sizing: DataGridColumnSizing;
  /** Requested width, before flex allocation. */
  readonly width: number | undefined;
  /** Physical width used by cell and sticky-region layout. */
  readonly resolvedWidth: number;
  readonly flex: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly pin: DataGridColumnPin;
  /** Alias that makes the sticky policy explicit at render call sites. */
  readonly sticky: DataGridColumnPin;
}

export interface DataGridColumnRegions {
  readonly left: readonly DataGridColumnLayout[];
  readonly scroll: readonly DataGridColumnLayout[];
  readonly right: readonly DataGridColumnLayout[];
  readonly visible: readonly DataGridColumnLayout[];
  readonly totalWidth: number;
  readonly viewportWidth: number;
  readonly leftWidth: number;
  readonly rightWidth: number;
}

export interface DataGridColumnLayoutOptions {
  readonly rows?: readonly DataGridRow[];
  readonly viewportColumns?: number;
  readonly state?: DataGridColumnState | DataGridColumnStateInput;
}

export interface DataGridColumnResizeContext {
  readonly inputRoute?: "keyboard" | "pointer" | "programmatic";
  readonly key?: string;
  readonly width?: number;
  readonly delta?: number;
  readonly phase?: "cancel" | "move" | "press" | "release";
  readonly pointer?: Readonly<{
    readonly phase?: "cancel" | "move" | "press" | "release";
    readonly x?: number;
    readonly dx?: number;
    readonly deltaColumn?: number;
  }>;
}

export type DataGridColumnResizeInput = number | DataGridColumnResizeContext | UIActionContext;

export interface DataGridColumnStateChange {
  readonly kind: "resize" | "set-order" | "set-visibility" | "set-pinning";
  readonly columnId?: string;
  readonly inputRoute?: "keyboard" | "pointer" | "programmatic";
}

export interface DataGridColumnModelOptions extends DataGridColumnLayoutOptions {
  readonly columns: readonly DataGridColumnDefinition[];
  readonly state?: DataGridColumnState | DataGridColumnStateInput;
  readonly initialState?: DataGridColumnStateInput;
  readonly resizeStep?: number;
  readonly onChange?: (state: DataGridColumnState, change: DataGridColumnStateChange) => void;
}

export interface DataGridColumnModel {
  readonly controlled: boolean;
  readonly state: DataGridColumnState;
  readonly columns: readonly DataGridColumnLayout[];
  readonly regions: DataGridColumnRegions;
  /** Apply a fresh definition set without losing surviving ID-keyed state. */
  update(
    columns: readonly DataGridColumnDefinition[],
    rows?: readonly DataGridRow[],
    resizeStep?: number,
  ): DataGridColumnState;
  /** Supply the next controlled snapshot or replace the uncontrolled snapshot. */
  setState(state: DataGridColumnState | DataGridColumnStateInput): DataGridColumnState;
  resize(columnId: string, input: DataGridColumnResizeInput): DataGridColumnState;
  setOrder(order: readonly string[]): DataGridColumnState;
  setVisibility(columnId: string, visible: boolean): DataGridColumnState;
  setPinning(columnId: string, pin: DataGridColumnPin): DataGridColumnState;
}

const MAX_DATA_GRID_COLUMN_WIDTH = 512;
const MAX_DATA_GRID_COLUMN_COUNT = 256;
const MAX_DATA_GRID_CONTENT_ROWS = 512;
const MAX_DATA_GRID_TOTAL_COLUMN_WIDTH = MAX_DATA_GRID_COLUMN_COUNT * MAX_DATA_GRID_COLUMN_WIDTH;

/** Normalize controlled or initial column state without mutating caller data. */
export function normalizeDataGridColumnState(
  input: DataGridColumnState | DataGridColumnStateInput = {},
  columns: readonly DataGridColumnDefinition[] = [],
): DataGridColumnState {
  const unique = uniqueColumns(columns);
  const ids = unique.map(({ column }) => column.id);
  const known = new Set(ids);
  const source = input as DataGridColumnStateInput;
  const requestedOrder = source.order ?? source.columnOrder;
  const order = orderedIds(requestedOrder, ids, known);
  const sourceVisibility = source.visibility ?? source.columnVisibility;
  const visibility: Record<string, boolean> = {};
  for (const id of ids) {
    const value = sourceVisibility?.[id];
    if (typeof value === "boolean") visibility[id] = value;
  }
  for (const id of source.visibleIds ?? []) {
    if (known.has(id)) visibility[id] = true;
  }
  for (const id of source.hiddenIds ?? []) {
    if (known.has(id)) visibility[id] = false;
  }
  const widths = numberMap(source.widths ?? source.columnWidths, known);
  const pinning = pinMap(source.pinning ?? source.columnPinning, known);
  return freezeColumnState({ order, visibility, widths, pinning });
}

export const createDataGridColumnState = normalizeDataGridColumnState;

/** Retain ID-keyed column choices while dropping definitions that disappeared. */
export function reconcileDataGridColumnState(
  previous: DataGridColumnState | DataGridColumnStateInput,
  columns: readonly DataGridColumnDefinition[],
): DataGridColumnState {
  return normalizeDataGridColumnState(previous, columns);
}

/** Resolve order, visibility, widths, and sticky regions in one deterministic pass. */
export function resolveDataGridColumns(
  columns: readonly DataGridColumnDefinition[],
  options: DataGridColumnLayoutOptions = {},
): readonly DataGridColumnLayout[] {
  const unique = uniqueColumns(columns);
  const state = normalizeDataGridColumnState(options.state ?? {}, columns);
  const byId = new Map(unique.map((entry) => [entry.column.id, entry]));
  const ordered = state.order
    .map((id) => byId.get(id))
    .filter((entry): entry is (typeof unique)[number] => entry !== undefined);
  const viewport = boundedColumns(options.viewportColumns);
  const provisional = ordered.map((entry, index) =>
    columnLayout(entry, index, state, options.rows ?? []),
  );
  return Object.freeze(withResolvedWidths(provisional, viewport));
}

/** Group resolved columns into stable sticky and scrollable regions. */
export function dataGridColumnRegions(
  columns: readonly DataGridColumnLayout[],
  viewportColumns?: number,
): DataGridColumnRegions {
  const viewportWidth = boundedColumns(viewportColumns);
  const visible = columns.filter((column) => column.visible).slice(0, MAX_DATA_GRID_COLUMN_COUNT);
  const left = visible.filter((column) => column.pin === "left");
  const right = visible.filter((column) => column.pin === "right");
  const scroll = visible.filter((column) => column.pin === null);
  return Object.freeze({
    left: Object.freeze(left),
    right: Object.freeze(right),
    scroll: Object.freeze(scroll),
    visible: Object.freeze(visible),
    totalWidth: regionWidth(visible),
    viewportWidth,
    leftWidth: regionWidth(left),
    rightWidth: regionWidth(right),
  });
}

/** Return a cell-safe width style for either a wide or stacked projection. */
export function dataGridColumnStyle(
  column: Pick<DataGridColumnLayout, "resolvedWidth">,
  compact = false,
  style?: UIStyle,
): UIStyle {
  return mergeLayout(style, {
    width: cells(compact ? 1 : boundedWidth(column.resolvedWidth, 1)),
    overflow: style?.layout?.overflow ?? "clip",
  });
}

/**
 * Resize by an absolute width, a keyboard step, or one pointer delta. All
 * paths use the same bounded update so keyboard and pointer behavior agree.
 */
export function resizeDataGridColumn(
  state: DataGridColumnState,
  columns: readonly DataGridColumnDefinition[],
  columnId: string,
  input: DataGridColumnResizeInput,
  rows: readonly DataGridRow[] = [],
  resizeStep = 1,
): DataGridColumnState {
  const entry = uniqueColumns(columns).find((candidate) => candidate.column.id === columnId);
  const column = entry?.column;
  if (column === undefined || entry === undefined) return state;
  const current = state.widths[columnId] ?? sourceColumnWidth(column, rows, 1, entry.sourceIndex);
  const minimum = columnMinimum(column);
  const maximum = columnMaximum(column, minimum);
  const normalized = resizeIntent(
    input,
    column,
    current,
    minimum,
    maximum,
    rows,
    entry.sourceIndex,
    resizeStep,
  );
  if (normalized === undefined || normalized === current) return state;
  return freezeColumnState({
    ...state,
    widths: Object.freeze({ ...state.widths, [columnId]: normalized }),
  });
}

/** Build a model that keeps uncontrolled state and accepts controlled snapshots. */
export function createDataGridColumnModel(
  options: DataGridColumnModelOptions,
): DataGridColumnModel {
  return new DataGridColumnModelImpl(options);
}

interface ColumnEntry {
  readonly column: DataGridColumnDefinition;
  readonly sourceIndex: number;
}

class DataGridColumnModelImpl implements DataGridColumnModel {
  readonly controlled: boolean;
  #columns: readonly DataGridColumnDefinition[];
  #rows: readonly DataGridRow[];
  #viewportColumns: number | undefined;
  #resizeStep: number;
  #state: DataGridColumnState;
  #drag:
    | {
        readonly columnId: string;
        readonly originWidth: number;
        readonly tentativeWidth: number;
        readonly originX?: number;
      }
    | undefined;
  readonly #onChange: DataGridColumnModelOptions["onChange"];

  constructor(options: DataGridColumnModelOptions) {
    this.controlled = options.state !== undefined;
    this.#columns = uniqueColumns(options.columns).map(({ column }) => column);
    this.#rows = options.rows ?? [];
    this.#viewportColumns = options.viewportColumns;
    this.#resizeStep = boundedStep(options.resizeStep ?? 1);
    this.#onChange = options.onChange;
    const initial = options.state ?? options.initialState ?? {};
    this.#state = normalizeDataGridColumnState(initial, this.#columns);
  }

  get state(): DataGridColumnState {
    return this.#state;
  }

  get columns(): readonly DataGridColumnLayout[] {
    return resolveDataGridColumns(this.#columns, {
      rows: this.#rows,
      state: this.#state,
      viewportColumns: this.#viewportColumns,
    });
  }

  get regions(): DataGridColumnRegions {
    return dataGridColumnRegions(this.columns, this.#viewportColumns);
  }

  update(
    columns: readonly DataGridColumnDefinition[],
    rows: readonly DataGridRow[] = this.#rows,
    resizeStep = this.#resizeStep,
  ): DataGridColumnState {
    const nextColumns = uniqueColumns(columns).map(({ column }) => column);
    const columnsChanged =
      nextColumns.length !== this.#columns.length ||
      nextColumns.some((column, index) => column !== this.#columns[index]);
    const nextResizeStep = boundedStep(resizeStep);
    if (!columnsChanged && rows === this.#rows && nextResizeStep === this.#resizeStep)
      return this.#state;
    this.#resizeStep = nextResizeStep;
    if (!columnsChanged) {
      this.#rows = rows;
      return this.#state;
    }
    this.#columns = nextColumns;
    this.#rows = rows;
    this.#state = reconcileDataGridColumnState(this.#state, this.#columns);
    const dragColumnId = this.#drag?.columnId;
    if (dragColumnId !== undefined && !this.#columns.some((column) => column.id === dragColumnId))
      this.#drag = undefined;
    return this.#state;
  }

  setState(state: DataGridColumnState | DataGridColumnStateInput): DataGridColumnState {
    this.#state = normalizeDataGridColumnState(state, this.#columns);
    return this.#state;
  }

  resize(columnId: string, input: DataGridColumnResizeInput): DataGridColumnState {
    const context = resizeContext(input);
    const column = this.#columns.find((entry) => entry.id === columnId);
    if (column === undefined) return this.#state;
    if (context.key === "Escape") return this.cancelResize(columnId);
    if (context.inputRoute === "pointer" || context.pointer !== undefined)
      return this.resizePointer(columnId, column, context);
    return this.applyResize(
      columnId,
      input,
      context.inputRoute === "programmatic" || typeof input === "number"
        ? "programmatic"
        : "keyboard",
    );
  }

  private cancelResize(columnId: string): DataGridColumnState {
    const drag = this.#drag?.columnId === columnId ? this.#drag : undefined;
    this.#drag = undefined;
    return drag === undefined
      ? this.#state
      : this.applyWidth(
          columnId,
          drag.originWidth,
          "pointer",
          drag.tentativeWidth !== drag.originWidth,
        );
  }

  private resizePointer(
    columnId: string,
    column: DataGridColumnDefinition,
    context: DataGridColumnResizeContext,
  ): DataGridColumnState {
    const pointer = context.pointer;
    const phase = pointer?.phase ?? context.phase;
    if (phase === "cancel") return this.cancelResize(columnId);
    if (phase === "press") {
      const current = this.currentWidth(column);
      this.#drag = {
        columnId,
        originWidth: current,
        tentativeWidth: current,
        ...(pointer?.x === undefined ? {} : { originX: pointer.x }),
      };
    }
    const drag = this.#drag?.columnId === columnId ? this.#drag : undefined;
    const coordinateWidth =
      pointer?.x !== undefined && drag?.originX !== undefined
        ? drag.originWidth + pointer.x - drag.originX
        : undefined;
    const delta = pointer?.dx ?? pointer?.deltaColumn ?? context.delta;
    const requestedWidth =
      context.width ??
      coordinateWidth ??
      (delta === undefined
        ? undefined
        : (drag?.tentativeWidth ?? this.currentWidth(column)) + delta);
    let next = this.#state;
    if (requestedWidth !== undefined) next = this.applyWidth(columnId, requestedWidth, "pointer");
    if (phase === "release") this.#drag = undefined;
    else if (drag !== undefined && requestedWidth !== undefined)
      this.#drag = { ...drag, tentativeWidth: this.currentWidth(column, next) };
    return next;
  }

  setOrder(order: readonly string[]): DataGridColumnState {
    const next = normalizeDataGridColumnState({ ...this.#state, order }, this.#columns);
    return this.commit(next, { kind: "set-order" });
  }

  setVisibility(columnId: string, visible: boolean): DataGridColumnState {
    if (!this.#columns.some((column) => column.id === columnId)) return this.#state;
    const next = normalizeDataGridColumnState(
      { ...this.#state, visibility: { ...this.#state.visibility, [columnId]: visible } },
      this.#columns,
    );
    return this.commit(next, { kind: "set-visibility", columnId });
  }

  setPinning(columnId: string, pin: DataGridColumnPin): DataGridColumnState {
    if (!this.#columns.some((column) => column.id === columnId)) return this.#state;
    const next = normalizeDataGridColumnState(
      { ...this.#state, pinning: { ...this.#state.pinning, [columnId]: pin } },
      this.#columns,
    );
    return this.commit(next, { kind: "set-pinning", columnId });
  }

  private applyResize(
    columnId: string,
    input: DataGridColumnResizeInput,
    inputRoute: "keyboard" | "programmatic",
  ): DataGridColumnState {
    const column = this.#columns.find((entry) => entry.id === columnId);
    if (column === undefined) return this.#state;
    const next = resizeDataGridColumn(
      this.#state,
      this.#columns,
      columnId,
      input,
      this.#rows,
      this.#resizeStep,
    );
    return this.commit(next, { kind: "resize", columnId, inputRoute });
  }

  private applyWidth(
    columnId: string,
    width: number,
    inputRoute: "pointer" | "programmatic",
    notifyUnchanged = false,
  ): DataGridColumnState {
    return this.commit(
      resizeDataGridColumn(
        this.#state,
        this.#columns,
        columnId,
        width,
        this.#rows,
        this.#resizeStep,
      ),
      { kind: "resize", columnId, inputRoute },
      notifyUnchanged,
    );
  }

  private currentWidth(
    column: DataGridColumnDefinition,
    state: DataGridColumnState = this.#state,
  ): number {
    const explicit = state.widths[column.id];
    if (explicit !== undefined) return explicit;
    const sourceIndex = uniqueColumns(this.#columns).find(
      (entry) => entry.column.id === column.id,
    )?.sourceIndex;
    return sourceColumnWidth(column, this.#rows, 1, sourceIndex ?? 0);
  }

  private commit(
    next: DataGridColumnState,
    change: DataGridColumnStateChange,
    notifyUnchanged = false,
  ): DataGridColumnState {
    const previous = this.#state;
    if (this.#onChange !== undefined && (next !== previous || notifyUnchanged))
      this.#onChange(next, change);
    if (!this.controlled) this.#state = next;
    return next;
  }
}

function uniqueColumns(columns: readonly DataGridColumnDefinition[]): readonly ColumnEntry[] {
  const seen = new Set<string>();
  const unique: ColumnEntry[] = [];
  for (let index = 0; index < Math.min(columns.length, MAX_DATA_GRID_COLUMN_COUNT); index += 1) {
    const column = columns[index];
    if (column === undefined || seen.has(column.id)) continue;
    seen.add(column.id);
    unique.push({ column, sourceIndex: index });
  }
  return unique;
}

function orderedIds(
  requested: readonly string[] | undefined,
  ids: readonly string[],
  known: ReadonlySet<string>,
): readonly string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const id of requested ?? []) {
    if (known.has(id) && !seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }
  return Object.freeze(order);
}

function numberMap(
  source: Readonly<Record<string, number>> | undefined,
  known: ReadonlySet<string>,
): Readonly<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const [id, value] of Object.entries(source ?? {})) {
    if (!known.has(id) || !Number.isFinite(value)) continue;
    result[id] = Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, Math.floor(value)));
  }
  return Object.freeze(result);
}

function pinMap(
  source: Readonly<Record<string, DataGridColumnPin | boolean | undefined>> | undefined,
  known: ReadonlySet<string>,
): Readonly<Record<string, DataGridColumnPin>> {
  const result: Record<string, DataGridColumnPin> = {};
  for (const [id, value] of Object.entries(source ?? {})) {
    if (!known.has(id)) continue;
    const pin = normalizePin(value);
    if (pin !== undefined) result[id] = pin;
  }
  return Object.freeze(result);
}

function freezeColumnState(input: Omit<DataGridColumnState, "kind">): DataGridColumnState {
  return Object.freeze({
    kind: "data-grid-column-state" as const,
    order: Object.freeze([...input.order]),
    visibility: Object.freeze({ ...input.visibility }),
    widths: Object.freeze({ ...input.widths }),
    pinning: Object.freeze({ ...input.pinning }),
  });
}

function columnLayout(
  entry: ColumnEntry,
  index: number,
  state: DataGridColumnState,
  rows: readonly DataGridRow[],
): DataGridColumnLayout {
  const { column } = entry;
  const minimum = columnMinimum(column);
  const maximum = columnMaximum(column, minimum);
  const stateWidth = state.widths[column.id];
  const requested = stateWidth ?? sourceColumnWidth(column, rows, minimum, entry.sourceIndex);
  const sizing =
    stateWidth !== undefined || typeof column.width === "number"
      ? "fixed"
      : column.width === "content" || column.width === "auto"
        ? "content"
        : "flex";
  const visible =
    state.visibility[column.id] ?? (column.visible !== false && column.hidden !== true);
  const pin = state.pinning[column.id] ?? columnPin(column);
  return {
    id: column.id,
    column,
    sourceIndex: entry.sourceIndex,
    index,
    visible,
    sizing,
    width: sizing === "flex" ? undefined : clampWidth(requested, minimum, maximum),
    resolvedWidth: 1,
    flex: boundedFlex(column.flex),
    minWidth: minimum,
    maxWidth: maximum,
    pin,
    sticky: pin,
  };
}

function withResolvedWidths(
  columns: readonly DataGridColumnLayout[],
  viewport: number,
): readonly DataGridColumnLayout[] {
  const visible = columns.filter((column) => column.visible);
  const fixedTotal = visible.reduce((sum, column) => boundedColumnTotal(sum, column.width), 0);
  const flexible = visible.filter((column) => column.width === undefined);
  const remainder = Math.max(0, viewport - fixedTotal);
  const allocations = allocateFlex(flexible, remainder);
  return columns.map((column) => ({
    ...column,
    resolvedWidth: column.visible
      ? clampWidth(
          column.width ?? allocations.get(column.id) ?? column.minWidth,
          column.minWidth,
          column.maxWidth,
        )
      : 0,
  }));
}

function allocateFlex(
  columns: readonly DataGridColumnLayout[],
  available: number,
): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  if (columns.length === 0) return result;
  const totalWeight = columns.reduce(
    (sum, column) => boundedColumnTotal(sum, boundedFlex(column.flex)),
    0,
  );
  let allocated = 0;
  const fractions: { readonly id: string; readonly fraction: number }[] = [];
  for (const column of columns) {
    const exact = (available * boundedFlex(column.flex)) / totalWeight;
    const whole = Math.max(column.minWidth, Math.floor(exact));
    result.set(column.id, Math.min(column.maxWidth, whole));
    allocated += result.get(column.id) ?? 0;
    fractions.push({ id: column.id, fraction: exact - Math.floor(exact) });
  }
  fractions.sort(
    (left, right) => right.fraction - left.fraction || left.id.localeCompare(right.id),
  );
  let remaining = Math.max(0, available - allocated);
  while (remaining > 0 && fractions.length > 0) {
    let changed = false;
    for (const fraction of fractions) {
      if (remaining === 0) break;
      const column = columns.find((entry) => entry.id === fraction.id);
      if (column === undefined) continue;
      const current = result.get(column.id) ?? column.minWidth;
      if (current >= column.maxWidth) continue;
      result.set(column.id, current + 1);
      remaining -= 1;
      changed = true;
    }
    if (!changed) break;
  }
  return result;
}

function sourceColumnWidth(
  column: DataGridColumnDefinition,
  rows: readonly DataGridRow[],
  minimum: number,
  sourceIndex = 0,
): number {
  if (typeof column.width === "number") return column.width;
  if (column.width !== "content" && column.width !== "auto") return minimum;
  let width = textWidth(column.label);
  const limit = Math.min(rows.length, MAX_DATA_GRID_CONTENT_ROWS);
  for (let index = 0; index < limit; index += 1) {
    const row = rows[index];
    if (row === undefined) continue;
    width = Math.max(
      width,
      textWidth(dataGridCellText(dataGridCellAt(row.cells, column.id, sourceIndex))),
    );
  }
  return width;
}

function textWidth(value: string): number {
  const metrics = graphemeMetrics(value);
  return Math.max(
    1,
    metrics.widths.reduce((sum, width) => sum + width, 0),
  );
}

function columnMinimum(column: DataGridColumnDefinition): number {
  return boundedWidth(column.minWidth, 1);
}

function columnMaximum(column: DataGridColumnDefinition, minimum: number): number {
  return Math.max(minimum, boundedWidth(column.maxWidth, MAX_DATA_GRID_COLUMN_WIDTH));
}

function boundedWidth(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, Math.floor(value)));
}

function boundedFlex(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value)
    ? 1
    : Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, Math.floor(value)));
}

function clampWidth(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, boundedWidth(value, minimum)));
}

function boundedStep(value: number): number {
  return boundedWidth(value, 1);
}

function columnPin(column: DataGridColumnDefinition): DataGridColumnPin {
  return normalizePin(column.pin ?? column.pinned ?? column.sticky) ?? null;
}

function normalizePin(
  value: DataGridColumnPin | boolean | undefined,
): DataGridColumnPin | undefined {
  if (value === true || value === "left") return "left";
  if (value === "right") return "right";
  if (value === false || value === null) return null;
  return undefined;
}

function resizeIntent(
  input: DataGridColumnResizeInput,
  column: DataGridColumnDefinition,
  current: number,
  minimum: number,
  maximum: number,
  rows: readonly DataGridRow[],
  sourceIndex: number,
  resizeStep: number,
): number | undefined {
  if (typeof input === "number") return clampWidth(input, minimum, maximum);
  const context = resizeContext(input);
  if (context.width !== undefined) return clampWidth(context.width, minimum, maximum);
  const key = context.key;
  if (key === "Home") {
    return clampWidth(sourceColumnWidth(column, rows, minimum, sourceIndex), minimum, maximum);
  }
  const step = boundedStep(column.resizeStep ?? resizeStep);
  if (key === "ArrowLeft") return clampWidth(current - step, minimum, maximum);
  if (key === "ArrowRight") return clampWidth(current + step, minimum, maximum);
  if (context.delta !== undefined) return clampWidth(current + context.delta, minimum, maximum);
  const delta = context.pointer?.dx ?? context.pointer?.deltaColumn;
  return delta === undefined ? undefined : clampWidth(current + delta, minimum, maximum);
}

function resizeContext(input: DataGridColumnResizeInput): DataGridColumnResizeContext {
  if (typeof input !== "object" || input === null) return { width: input };
  const pointer = resizePointer(input.pointer);
  const phase = "phase" in input && isResizePhase(input.phase) ? input.phase : undefined;
  return {
    inputRoute: input.inputRoute,
    key: input.key,
    width: "width" in input && typeof input.width === "number" ? input.width : undefined,
    delta: "delta" in input && typeof input.delta === "number" ? input.delta : undefined,
    phase: pointer?.phase ?? phase,
    pointer,
  };
}

function resizePointer(
  pointer: UIActionContext["pointer"] | DataGridColumnResizeContext["pointer"],
): DataGridColumnResizeContext["pointer"] | undefined {
  if (pointer === undefined) return undefined;
  return {
    phase: isResizePhase(pointer.phase) ? pointer.phase : undefined,
    x: pointer.x,
    dx: pointer.dx,
    deltaColumn: pointer.deltaColumn,
  };
}

function isResizePhase(value: unknown): value is NonNullable<DataGridColumnResizeContext["phase"]> {
  return value === "cancel" || value === "move" || value === "press" || value === "release";
}

function regionWidth(columns: readonly DataGridColumnLayout[]): number {
  return columns.reduce((sum, column) => boundedColumnTotal(sum, column.resolvedWidth), 0);
}

function boundedColumnTotal(total: number, width: number | undefined): number {
  if (width === undefined) return total;
  return Math.min(MAX_DATA_GRID_TOTAL_COLUMN_WIDTH, total + boundedWidth(width, 1));
}
