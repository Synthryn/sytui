import type {
  DataGridColumnDefinition,
  DataGridColumnPin,
  DataGridColumnState,
  DataGridColumnStateInput,
} from "./data-grid-columns.ts";

export const MAX_DATA_GRID_COLUMN_WIDTH = 512;
export const MAX_DATA_GRID_COLUMN_COUNT = 256;
export const MAX_DATA_GRID_CONTENT_ROWS = 512;
export const MAX_DATA_GRID_TOTAL_COLUMN_WIDTH =
  MAX_DATA_GRID_COLUMN_COUNT * MAX_DATA_GRID_COLUMN_WIDTH;

export interface ColumnEntry {
  readonly column: DataGridColumnDefinition;
  readonly sourceIndex: number;
}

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

export function uniqueColumns(
  columns: readonly DataGridColumnDefinition[],
): readonly ColumnEntry[] {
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

export function freezeColumnState(input: Omit<DataGridColumnState, "kind">): DataGridColumnState {
  return Object.freeze({
    kind: "data-grid-column-state" as const,
    order: Object.freeze([...input.order]),
    visibility: Object.freeze({ ...input.visibility }),
    widths: Object.freeze({ ...input.widths }),
    pinning: Object.freeze({ ...input.pinning }),
  });
}

export function normalizePin(
  value: DataGridColumnPin | boolean | undefined,
): DataGridColumnPin | undefined {
  if (value === true || value === "left") return "left";
  if (value === "right") return "right";
  if (value === false || value === null) return null;
  return undefined;
}
