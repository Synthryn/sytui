import {
  View as NativeView,
  type UIActionContext,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import { graphemeMetrics } from "@sytui/controllers";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { cleanProps, boundedComponentId } from "./component-utils.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { dataGridCellAt, dataGridCellText } from "./data-grid-helpers.ts";
import type { DataGridColumn, DataGridRow } from "./data-grid-types.ts";
import { ResizableRegion } from "./resizable-region.ts";
import { Text } from "./controls.ts";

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
  const visible = columns.filter((column) => column.visible);
  const left = visible.filter((column) => column.pin === "left");
  const right = visible.filter((column) => column.pin === "right");
  const scroll = visible.filter((column) => column.pin === null);
  return Object.freeze({
    left: Object.freeze(left),
    right: Object.freeze(right),
    scroll: Object.freeze(scroll),
    visible: Object.freeze(visible),
    totalWidth: visible.reduce((sum, column) => sum + column.resolvedWidth, 0),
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
    width: cells(compact ? 1 : Math.max(1, column.resolvedWidth)),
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
  #state: DataGridColumnState;
  #drag: { readonly columnId: string; readonly width: number; readonly x?: number } | undefined;
  readonly #onChange: DataGridColumnModelOptions["onChange"];

  constructor(options: DataGridColumnModelOptions) {
    this.controlled = options.state !== undefined;
    this.#columns = uniqueColumns(options.columns).map(({ column }) => column);
    this.#rows = options.rows ?? [];
    this.#viewportColumns = options.viewportColumns;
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
  ): DataGridColumnState {
    this.#columns = uniqueColumns(columns).map(({ column }) => column);
    this.#rows = rows;
    this.#state = reconcileDataGridColumnState(this.#state, this.#columns);
    this.#drag = undefined;
    return this.#state;
  }

  setState(state: DataGridColumnState | DataGridColumnStateInput): DataGridColumnState {
    this.#state = normalizeDataGridColumnState(state, this.#columns);
    this.#drag = undefined;
    return this.#state;
  }

  resize(columnId: string, input: DataGridColumnResizeInput): DataGridColumnState {
    const context = resizeContext(input);
    const column = this.#columns.find((entry) => entry.id === columnId);
    if (column === undefined) return this.#state;
    const pointer = context.pointer;
    const phase = pointer?.phase ?? context.phase;
    if (context.inputRoute === "pointer" || pointer !== undefined) {
      if (phase === "cancel") {
        const restored = this.#drag?.columnId === columnId ? this.#drag.width : undefined;
        this.#drag = undefined;
        return restored === undefined
          ? this.#state
          : this.applyWidth(columnId, restored, "pointer");
      }
      if (phase === "press") {
        const current = this.currentWidth(column);
        this.#drag = {
          columnId,
          width: current,
          ...(pointer?.x === undefined ? {} : { x: pointer.x }),
        };
      }
      const pointerDelta =
        pointer?.x !== undefined && this.#drag?.x !== undefined
          ? pointer.x - this.#drag.x
          : undefined;
      const delta = pointer?.dx ?? pointer?.deltaColumn ?? context.delta ?? pointerDelta;
      const width = context.width;
      const next =
        width === undefined && delta === undefined
          ? this.#state
          : width !== undefined
            ? this.applyWidth(columnId, width, "pointer")
            : this.applyWidth(columnId, this.currentWidth(column) + (delta ?? 0), "pointer");
      if (phase === "release") this.#drag = undefined;
      else if (pointer?.x !== undefined && this.#drag !== undefined) {
        this.#drag = { ...this.#drag, x: pointer.x };
      }
      return next;
    }
    return this.applyResize(columnId, input, "keyboard");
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
    const next = resizeDataGridColumn(this.#state, this.#columns, columnId, input, this.#rows);
    return this.commit(next, { kind: "resize", columnId, inputRoute });
  }

  private applyWidth(
    columnId: string,
    width: number,
    inputRoute: "pointer" | "programmatic",
  ): DataGridColumnState {
    return this.commit(
      resizeDataGridColumn(this.#state, this.#columns, columnId, width, this.#rows),
      { kind: "resize", columnId, inputRoute },
    );
  }

  private currentWidth(column: DataGridColumnDefinition): number {
    const explicit = this.#state.widths[column.id];
    if (explicit !== undefined) return explicit;
    const sourceIndex = this.#columns.findIndex((entry) => entry.id === column.id);
    return sourceColumnWidth(column, this.#rows, 1, Math.max(0, sourceIndex));
  }

  private commit(
    next: DataGridColumnState,
    change: DataGridColumnStateChange,
  ): DataGridColumnState {
    const previous = this.#state;
    if (this.#onChange !== undefined && next !== previous) this.#onChange(next, change);
    if (!this.controlled) this.#state = next;
    return next;
  }
}

export interface DataGridColumnHeaderProps extends UICommonProps {
  readonly column: DataGridColumnLayout | DataGridColumnDefinition;
  readonly viewportColumns?: number;
  readonly compact?: boolean;
  readonly disabled?: boolean;
  readonly resizeCommandId?: string;
  readonly resizeStep?: number;
  readonly label?: string;
}

/** Render one column header with a stable, ResizableRegion-backed handle. */
export function DataGridColumnHeader(props: DataGridColumnHeaderProps): UIElement {
  const {
    children,
    column: sourceColumn,
    viewportColumns,
    compact = responsiveMode(boundedColumns(viewportColumns)) === "narrow",
    disabled = false,
    label,
    resizeCommandId = "data-grid.column.resize",
    resizeStep = 1,
    ...rest
  } = props;
  const column = isColumnLayout(sourceColumn)
    ? sourceColumn
    : (resolveDataGridColumns([sourceColumn], { viewportColumns })[0] ??
      fallbackColumnLayout(sourceColumn));
  const definition = column.column;
  const width = compact ? 1 : column.resolvedWidth;
  const resizable = !compact && definition.resizable === true && width > 1;
  const headerId = rest.id;
  const baseId = boundedComponentId(String(headerId ?? `data-grid-column:${column.id}`));
  const handle = resizable
    ? columnResizeHandle({
        id: `${baseId}:resize`,
        label: `${label ?? column.column.label} column`,
        commandId: definition.resizeCommandId ?? resizeCommandId,
        resizeStep: definition.resizeStep ?? resizeStep,
        disabled,
      })
    : undefined;
  const content = children ?? Text({ text: column.column.label, label: column.column.label });
  const contentWidth = Math.max(1, width - (handle === undefined ? 0 : 1));
  const contentSurface = NativeView(
    cleanProps({
      children: content,
      style: mergeLayout(undefined, {
        width: cells(contentWidth),
        height: cells(1),
        overflow: "clip",
      }),
    }),
  );
  const headerChildren = handle === undefined ? [contentSurface] : [contentSurface, handle];
  const handleId = handle === undefined ? undefined : `${baseId}:resize:handle`;
  const relationships = handleId === undefined || handleId.length === 0 ? [] : [handleId];
  return NativeView(
    cleanProps({
      ...rest,
      children: headerChildren,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "row",
          width: cells(width),
          height: cells(1),
          overflow: "clip",
        }),
        { disabled, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          { ...rest.semantics, state: { ...rest.semantics?.state, disabled } },
          relationships,
        ),
        "columnheader",
        label ?? column.column.label,
      ),
    }),
  );
}

function columnResizeHandle(options: {
  readonly id: string;
  readonly label: string;
  readonly commandId: string;
  readonly resizeStep: number;
  readonly disabled: boolean;
}): UIElement | undefined {
  const step = boundedStep(options.resizeStep);
  const actionId = boundedComponentId(`${options.id}:action`);
  const region = ResizableRegion({
    id: options.id,
    label: options.label,
    axis: "horizontal",
    columns: 2,
    rows: 1,
    size: 1,
    minSize: 1,
    maxSize: 1,
    disabled: options.disabled,
    children: Text({ text: "" }),
    handleBindings: [
      createActionBinding({
        actionId,
        commandId: options.commandId,
        title: `resize ${options.label} by ${String(step)} cells`,
        disabled: options.disabled,
        keyboardRoutes: [
          { keys: ["ArrowLeft"] },
          { keys: ["ArrowRight"] },
          { keys: ["Home"] },
          { keys: ["Escape"] },
          { keys: ["Enter"] },
        ],
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ],
  });
  return region.children[1];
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
  const requested = stateWidth ?? sourceColumnWidth(column, rows, minimum);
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
  const fixedTotal = visible.reduce((sum, column) => sum + (column.width ?? 0), 0);
  const flexible = visible.filter((column) => column.width === undefined);
  const remainder = Math.max(0, viewport - fixedTotal);
  const allocations = allocateFlex(flexible, remainder);
  return columns.map((column) => ({
    ...column,
    resolvedWidth: column.visible
      ? (column.width ?? allocations.get(column.id) ?? column.minWidth)
      : 0,
  }));
}

function allocateFlex(
  columns: readonly DataGridColumnLayout[],
  available: number,
): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  if (columns.length === 0) return result;
  const totalWeight = columns.reduce((sum, column) => sum + column.flex, 0);
  let allocated = 0;
  const fractions: { readonly id: string; readonly fraction: number }[] = [];
  for (const column of columns) {
    const exact = (available * column.flex) / totalWeight;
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
  return value === undefined || !Number.isFinite(value) ? 1 : Math.max(1, Math.floor(value));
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
): number | undefined {
  if (typeof input === "number") return clampWidth(input, minimum, maximum);
  const context = resizeContext(input);
  if (context.width !== undefined) return clampWidth(context.width, minimum, maximum);
  const key = context.key;
  if (key === "Home") {
    return clampWidth(sourceColumnWidth(column, rows, minimum, sourceIndex), minimum, maximum);
  }
  const step = boundedStep(column.resizeStep ?? 1);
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

function isColumnLayout(
  column: DataGridColumnLayout | DataGridColumnDefinition,
): column is DataGridColumnLayout {
  return "resolvedWidth" in column && "column" in column;
}

function fallbackColumnLayout(column: DataGridColumnDefinition): DataGridColumnLayout {
  const minimum = columnMinimum(column);
  const maximum = columnMaximum(column, minimum);
  const width = clampWidth(sourceColumnWidth(column, [], minimum), minimum, maximum);
  const pin = columnPin(column);
  return {
    id: column.id,
    column,
    sourceIndex: 0,
    index: 0,
    visible: column.visible !== false,
    sizing: "fixed",
    width,
    resolvedWidth: width,
    flex: boundedFlex(column.flex),
    minWidth: minimum,
    maxWidth: maximum,
    pin,
    sticky: pin,
  };
}

function regionWidth(columns: readonly DataGridColumnLayout[]): number {
  return columns.reduce((sum, column) => sum + column.resolvedWidth, 0);
}
