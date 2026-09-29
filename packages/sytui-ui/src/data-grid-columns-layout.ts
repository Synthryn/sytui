import type { UIStyle } from "@sytui/jsx";
import { graphemeMetrics } from "@sytui/controllers";

import { cells, mergeLayout } from "./component-helpers.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { dataGridCellAt, dataGridCellText } from "./data-grid-helpers.ts";
import type {
  DataGridColumnDefinition,
  DataGridColumnLayout,
  DataGridColumnLayoutOptions,
  DataGridColumnPin,
  DataGridColumnRegions,
} from "./data-grid-columns.ts";
import {
  MAX_DATA_GRID_COLUMN_COUNT,
  MAX_DATA_GRID_COLUMN_WIDTH,
  MAX_DATA_GRID_CONTENT_ROWS,
  MAX_DATA_GRID_TOTAL_COLUMN_WIDTH,
  normalizeDataGridColumnState,
  normalizePin,
  type ColumnEntry,
  uniqueColumns,
} from "./data-grid-columns-state.ts";
import type { DataGridRow } from "./data-grid-types.ts";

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

function columnLayout(
  entry: ColumnEntry,
  index: number,
  state: ReturnType<typeof normalizeDataGridColumnState>,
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
  const fractions: { readonly id: string; readonly index: number; readonly fraction: number }[] =
    [];
  for (const column of columns) {
    const exact = (available * boundedFlex(column.flex)) / totalWeight;
    const whole = Math.max(column.minWidth, Math.floor(exact));
    result.set(column.id, Math.min(column.maxWidth, whole));
    allocated += result.get(column.id) ?? 0;
    fractions.push({ id: column.id, index: column.index, fraction: exact - Math.floor(exact) });
  }
  fractions.sort(
    (left, right) =>
      right.fraction - left.fraction ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : left.index - right.index),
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

export function sourceColumnWidth(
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

export function columnMinimum(column: DataGridColumnDefinition): number {
  return boundedWidth(column.minWidth, 1);
}

export function columnMaximum(column: DataGridColumnDefinition, minimum: number): number {
  return Math.max(minimum, boundedWidth(column.maxWidth, MAX_DATA_GRID_COLUMN_WIDTH));
}

export function boundedWidth(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, Math.floor(value)));
}

function boundedFlex(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value)
    ? 1
    : Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, Math.floor(value)));
}

export function clampWidth(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, boundedWidth(value, minimum)));
}

export function boundedStep(value: number): number {
  return boundedWidth(value, 1);
}

function columnPin(column: DataGridColumnDefinition): DataGridColumnPin {
  return normalizePin(column.pin ?? column.pinned ?? column.sticky) ?? null;
}

function regionWidth(columns: readonly DataGridColumnLayout[]): number {
  return columns.reduce((sum, column) => boundedColumnTotal(sum, column.resolvedWidth), 0);
}

function boundedColumnTotal(total: number, width: number | undefined): number {
  if (width === undefined) return total;
  return Math.min(MAX_DATA_GRID_TOTAL_COLUMN_WIDTH, total + boundedWidth(width, 1));
}
