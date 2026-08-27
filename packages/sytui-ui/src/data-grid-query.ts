import type { UIKey } from "@sytui/jsx";
import type { TableController } from "@sytui/controllers";

import { matchingSelectionSnapshot } from "./controllers.ts";
import { compositeWindowRange } from "./composite-window.ts";
import { activeTabIndex, collectionItemKeys, sameKey } from "./component-utils.ts";
import {
  assertEagerDataGridRowsBounded,
  filterDataGridRows,
  sortDataGridRows,
} from "./data-grid-helpers.ts";
import {
  MAX_DATA_GRID_QUERY_ROWS,
  queryDataGridSource,
  type DataGridSource,
} from "./data-grid-source.ts";
import type { DataGridCellRenderer, DataGridColumn, DataGridRow } from "./data-grid-types.ts";

const MAX_DATA_GRID_ACTIVE_PROBE = MAX_DATA_GRID_QUERY_ROWS;

export interface DataGridRowsState {
  readonly visibleSourceRows: readonly DataGridRow[];
  readonly visibleRowKeys: readonly (UIKey | undefined)[];
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly activeIndex: number;
  readonly sourceActiveIndex: number | undefined;
  readonly sourceStart: number;
  readonly totalCount: number;
  readonly range: Readonly<{ readonly start: number; readonly end: number }>;
}

export interface DataGridRowsInput {
  readonly columns: readonly DataGridColumn[];
  readonly controller: TableController | undefined;
  readonly dataSource: DataGridSource | undefined;
  readonly filterColumnIds: readonly string[] | undefined;
  readonly filterQuery: string | undefined;
  readonly activeId: UIKey | undefined;
  readonly activeRowId: UIKey | undefined;
  readonly selectedId: UIKey | undefined;
  readonly rows: readonly DataGridRow[] | undefined;
  readonly sortColumnId: string | undefined;
  readonly sortDirection: "ascending" | "descending" | undefined;
  readonly source: DataGridSource | undefined;
  readonly materializedRows: number;
  readonly queryOffset: number | undefined;
  readonly renderCell: DataGridCellRenderer | undefined;
}

export function materializeDataGridRows(options: DataGridRowsInput): DataGridRowsState {
  const lazySource = options.source ?? options.dataSource;
  assertEagerQueryBound(options, lazySource);
  if (
    lazySource === undefined &&
    options.rows !== undefined &&
    options.filterQuery === undefined &&
    (options.sortColumnId === undefined || options.sortDirection === undefined)
  ) {
    return materializeEagerWindow(options);
  }
  const queryResult =
    lazySource === undefined
      ? undefined
      : queryDataGridSource(lazySource, {
          filterQuery: options.filterQuery,
          filterColumnIds: options.filterColumnIds,
          sortColumnId: options.sortColumnId,
          sortDirection: options.sortDirection,
          limit: Math.min(MAX_DATA_GRID_QUERY_ROWS, options.materializedRows),
          offset: options.queryOffset,
          activeId: options.activeId,
          activeRowId: options.activeRowId,
          selectedId: options.selectedId,
        });
  const rows = options.rows ?? queryResult?.rows ?? [];
  const filteredRows =
    queryResult === undefined
      ? filterDataGridRows(rows, options.columns, options.filterQuery, options.filterColumnIds)
      : rows;
  const visibleSourceRows =
    queryResult === undefined
      ? sortDataGridRows(filteredRows, options.columns, options.sortColumnId, options.sortDirection)
      : filteredRows;
  const visibleRowKeys = collectionItemKeys(visibleSourceRows.map((row) => row.id));
  const selection = matchingGridSelection(
    options.controller,
    visibleSourceRows,
    queryResult?.start ?? 0,
  );
  const sourceActiveIndex = queryResult?.activeIndex;
  const activeIndex =
    sourceActiveIndex === undefined
      ? dataGridActiveIndex(
          visibleSourceRows,
          options.activeId,
          options.activeRowId,
          options.selectedId,
          selection?.activeIndex,
        )
      : sourceActiveIndex - (queryResult?.start ?? 0);
  const range =
    queryResult === undefined
      ? compositeWindowRange(visibleSourceRows.length, activeIndex, options.materializedRows)
      : { start: 0, end: visibleSourceRows.length };
  return {
    visibleSourceRows,
    visibleRowKeys,
    selection,
    activeIndex,
    sourceActiveIndex,
    sourceStart: queryResult?.start ?? range.start,
    totalCount: queryResult?.totalCount ?? visibleSourceRows.length,
    range,
  };
}

function assertEagerQueryBound(
  options: DataGridRowsInput,
  lazySource: DataGridSource | undefined,
): void {
  if (lazySource !== undefined || options.rows === undefined) return;
  if (options.filterQuery !== undefined) {
    assertEagerDataGridRowsBounded(options.rows, "filtering");
  }
  if (options.sortColumnId !== undefined && options.sortDirection !== undefined) {
    assertEagerDataGridRowsBounded(options.rows, "sorting");
  }
  if (
    options.activeId !== undefined ||
    options.activeRowId !== undefined ||
    options.selectedId !== undefined
  ) {
    assertEagerDataGridRowsBounded(options.rows, "identity lookup");
  }
}

function materializeEagerWindow(options: DataGridRowsInput): DataGridRowsState {
  const rows = options.rows ?? [];
  const activeIndex = eagerDataGridActiveIndex(
    rows,
    options.activeId,
    options.activeRowId,
    options.selectedId,
    options.controller?.snapshot.activeIndex,
  );
  const range = compositeWindowRange(rows.length, activeIndex, options.materializedRows);
  const visibleSourceRows = rows.slice(range.start, range.end);
  const visibleActiveIndex = activeIndex < 0 ? -1 : activeIndex - range.start;
  return {
    visibleSourceRows,
    visibleRowKeys: collectionItemKeys(visibleSourceRows.map((row) => row.id)),
    selection: matchingGridSelection(options.controller, visibleSourceRows, range.start),
    activeIndex: visibleActiveIndex,
    sourceActiveIndex: activeIndex < 0 ? undefined : activeIndex,
    sourceStart: range.start,
    totalCount: rows.length,
    range: { start: 0, end: visibleSourceRows.length },
  };
}

function eagerDataGridActiveIndex(
  rows: readonly DataGridRow[],
  activeId: UIKey | undefined,
  activeRowId: UIKey | undefined,
  selectedId: UIKey | undefined,
  controllerIndex: number | undefined,
): number {
  if (
    controllerIndex !== undefined &&
    Number.isSafeInteger(controllerIndex) &&
    controllerIndex >= 0 &&
    controllerIndex < rows.length &&
    rows[controllerIndex]?.disabled !== true
  ) {
    return controllerIndex;
  }
  for (const candidateId of [activeId, activeRowId, selectedId]) {
    if (candidateId === undefined) continue;
    const index = rows.findIndex((row) => row.disabled !== true && sameKey(row.id, candidateId));
    if (index >= 0) return index;
  }
  let firstEnabled = -1;
  const probeLimit = Math.min(rows.length, MAX_DATA_GRID_ACTIVE_PROBE);
  for (let index = 0; index < probeLimit; index += 1) {
    const row = rows[index];
    if (row === undefined || row.disabled === true) continue;
    firstEnabled = firstEnabled < 0 ? index : firstEnabled;
    if (row.active === true || row.selected === true) return index;
  }
  return firstEnabled;
}

function dataGridActiveIndex(
  rows: readonly DataGridRow[],
  activeId: UIKey | undefined,
  activeRowId: UIKey | undefined,
  selectedId: UIKey | undefined,
  controllerIndex: number | undefined,
): number {
  if (controllerIndex !== undefined) {
    const controllerRow = rows[controllerIndex];
    if (controllerRow !== undefined && controllerRow.disabled !== true) return controllerIndex;
  }
  for (const candidateId of [activeId, activeRowId]) {
    if (candidateId === undefined) continue;
    const index = rows.findIndex((row) => row.disabled !== true && sameKey(row.id, candidateId));
    if (index >= 0) return index;
  }
  const explicitActive = rows.findIndex((row) => row.active === true && row.disabled !== true);
  if (explicitActive >= 0) return explicitActive;
  return activeTabIndex(rows, selectedId);
}

function matchingGridSelection(
  controller: TableController | undefined,
  rows: readonly DataGridRow[],
  sourceStart: number,
): ReturnType<typeof matchingSelectionSnapshot> {
  if (controller === undefined) return undefined;
  const snapshot = controller.snapshot;
  const itemIds = rows.map((row) => row.id);
  const exact = sourceStart === 0 ? matchingSelectionSnapshot(snapshot, itemIds) : undefined;
  if (exact !== undefined) return exact;
  if (
    !Number.isSafeInteger(sourceStart) ||
    sourceStart < 0 ||
    sourceStart + itemIds.length > snapshot.items.length
  ) {
    return undefined;
  }
  for (let index = 0; index < itemIds.length; index += 1) {
    if (snapshot.items[sourceStart + index]?.id !== String(itemIds[index])) return undefined;
  }
  const selectedIndices = snapshot.selectedIndices
    .filter((index) => index >= sourceStart && index < sourceStart + itemIds.length)
    .map((index) => index - sourceStart);
  const activeIndex =
    snapshot.activeIndex >= sourceStart && snapshot.activeIndex < sourceStart + itemIds.length
      ? snapshot.activeIndex - sourceStart
      : -1;
  return Object.freeze({
    ...snapshot,
    items: Object.freeze(snapshot.items.slice(sourceStart, sourceStart + itemIds.length)),
    selectedIndices,
    activeIndex,
  });
}

export function countEnabledRows(rows: readonly DataGridRow[]): number {
  return rows.reduce((count, row) => count + (row.disabled === true ? 0 : 1), 0);
}

export function validateDataGridRowAuthority(
  rows: readonly DataGridRow[] | undefined,
  source: DataGridSource | undefined,
  dataSource: DataGridSource | undefined,
): void {
  if (source !== undefined && dataSource !== undefined) {
    throw new TypeError("DataGrid source cannot be combined with dataSource");
  }
  if (rows !== undefined && (source !== undefined || dataSource !== undefined)) {
    throw new TypeError("DataGrid rows cannot be combined with source or dataSource");
  }
}
