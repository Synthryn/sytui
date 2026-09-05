import type { UIKey } from "@sytui/jsx";
import type { TableController } from "@sytui/controllers";
import { VirtualList, type VirtualListDataSource, type VirtualListWindow } from "@sytui/core";

import { collectionActionKey, collectionItemKeys, sameKey } from "./component-utils.ts";
import {
  assertEagerDataGridRowsBounded,
  filterDataGridRows,
  sortDataGridRows,
} from "./data-grid-helpers.ts";
import {
  MAX_DATA_GRID_QUERY_ROWS,
  queryDataGridSource,
  type DataGridQueryFilterDescriptor,
  type DataGridQueryResult,
  type DataGridQuerySortDescriptor,
  type DataGridSource,
} from "./data-grid-source.ts";
import type { DataGridQuerySnapshot } from "./data-grid-resource.ts";
import type { DataGridCellRenderer, DataGridColumn, DataGridRow } from "./data-grid-types.ts";
import {
  resolveSelection,
  type ResolvedVirtualizedListSelection,
  type VirtualizedListSelectionState,
} from "./virtualized-list-selection.ts";

const MAX_DATA_GRID_ACTIVE_PROBE = MAX_DATA_GRID_QUERY_ROWS;

export interface DataGridRowsState {
  readonly visibleSourceRows: readonly DataGridRow[];
  readonly visibleRowKeys: readonly (UIKey | undefined)[];
  readonly selection: ResolvedVirtualizedListSelection | undefined;
  readonly selectionControlsRows: boolean;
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
  readonly filters: readonly DataGridQueryFilterDescriptor[] | undefined;
  readonly activeId: UIKey | undefined;
  readonly activeRowId: UIKey | undefined;
  readonly selectedId: UIKey | undefined;
  readonly rows: readonly DataGridRow[] | undefined;
  readonly sortColumnId: string | undefined;
  readonly sortDirection: "ascending" | "descending" | undefined;
  readonly sorts: readonly DataGridQuerySortDescriptor[] | undefined;
  readonly source: DataGridSource | undefined;
  readonly materializedRows: number;
  readonly queryOffset: number | undefined;
  readonly querySnapshot?: DataGridQuerySnapshot;
  readonly renderCell: DataGridCellRenderer | undefined;
  readonly selection: VirtualizedListSelectionState | undefined;
}

export function materializeDataGridRows(options: DataGridRowsInput): DataGridRowsState {
  const lazySource = options.source ?? options.dataSource;
  assertEagerQueryBound(options, lazySource);
  const selection = resolveSelection({ selection: options.selection }, options.controller);
  const queryActiveId =
    selection?.focusedId ?? selection?.activeId ?? dataGridQueryActiveId(options);
  const querySelectedId = selection?.selectedIds[0] ?? dataGridQuerySelectedId(options);
  const queryResult = dataGridQueryResult(options, lazySource, queryActiveId, querySelectedId);
  const rows = options.rows ?? queryResult?.rows ?? [];
  const filteredRows =
    queryResult === undefined
      ? filterDataGridRows(rows, options.columns, options.filterQuery, options.filterColumnIds)
      : rows;
  const orderedRows =
    queryResult === undefined
      ? sortDataGridRows(filteredRows, options.columns, options.sortColumnId, options.sortDirection)
      : filteredRows;
  const sourceStart = queryResult?.start ?? 0;
  const sourceActiveIndex = enabledQueryActiveIndex(queryResult, orderedRows);
  const sourceLocalActiveIndex =
    sourceActiveIndex === undefined ? undefined : sourceActiveIndex - sourceStart;
  const controllerLocalActiveIndex = controllerActiveIndex(options.controller, sourceStart);
  const activeIndex =
    sourceLocalActiveIndex ??
    dataGridActiveIndex(
      orderedRows,
      selection,
      queryActiveId,
      options.activeRowId,
      querySelectedId,
      controllerLocalActiveIndex,
    );
  const window = dataGridVirtualWindow(
    orderedRows,
    activeIndex,
    options.materializedRows,
    queryResult !== undefined,
  );
  const visibleSourceRows = Object.freeze(window.rows.map((row) => row.item));
  const visibleSourceStart = sourceStart + window.visibleStart;
  const visibleActiveIndex =
    activeIndex >= window.visibleStart && activeIndex < window.visibleEnd
      ? activeIndex - window.visibleStart
      : -1;
  return {
    visibleSourceRows,
    visibleRowKeys: collectionItemKeys(visibleSourceRows.map((row) => row.id)),
    selection,
    selectionControlsRows:
      options.controller !== undefined ||
      options.selection?.selectedId !== undefined ||
      options.selection?.selectedIds !== undefined,
    activeIndex: visibleActiveIndex,
    sourceActiveIndex: activeIndex < 0 ? undefined : sourceStart + activeIndex,
    sourceStart: visibleSourceStart,
    totalCount: queryResult?.totalCount ?? orderedRows.length,
    range: { start: 0, end: visibleSourceRows.length },
  };
}

function enabledQueryActiveIndex(
  result: DataGridQueryResult | undefined,
  rows: readonly DataGridRow[],
): number | undefined {
  if (result?.activeIndex === undefined) return undefined;
  const localIndex = result.activeIndex - result.start;
  return rows[localIndex]?.disabled === true ? undefined : result.activeIndex;
}

function dataGridQueryResult(
  options: DataGridRowsInput,
  lazySource: DataGridSource | undefined,
  activeId: UIKey | undefined,
  selectedId: UIKey | undefined,
): DataGridQueryResult | undefined {
  return (
    options.querySnapshot?.result ??
    (lazySource === undefined
      ? undefined
      : queryDataGridSource(lazySource, {
          filterQuery: options.filterQuery,
          filterColumnIds: options.filterColumnIds,
          filters: options.filters,
          sortColumnId: options.sortColumnId,
          sortDirection: options.sortDirection,
          sorts: options.sorts,
          limit: Math.min(MAX_DATA_GRID_QUERY_ROWS, options.materializedRows),
          offset: options.queryOffset,
          activeId,
          activeRowId: options.activeRowId,
          selectedId,
        }))
  );
}

function dataGridQueryActiveId(options: DataGridRowsInput): UIKey | undefined {
  return options.activeId ?? dataGridIdentityQuery(options)?.activeId;
}

function dataGridQuerySelectedId(options: DataGridRowsInput): UIKey | undefined {
  return options.selectedId ?? dataGridIdentityQuery(options)?.selectedId;
}

function dataGridIdentityQuery(options: DataGridRowsInput) {
  const snapshot = options.querySnapshot;
  if (snapshot === undefined) return undefined;
  return snapshot.retainedQuery ?? snapshot.query;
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
    options.selectedId !== undefined ||
    (options.selection?.activeId !== undefined && options.selection.activeId !== null) ||
    (options.selection?.focusedId !== undefined && options.selection.focusedId !== null) ||
    (options.selection?.selectedId !== undefined && options.selection.selectedId !== null) ||
    (options.selection?.selectedIds?.length ?? 0) > 0
  ) {
    assertEagerDataGridRowsBounded(options.rows, "identity lookup");
  }
}

function dataGridActiveIndex(
  rows: readonly DataGridRow[],
  selection: ResolvedVirtualizedListSelection | undefined,
  activeId: UIKey | undefined,
  activeRowId: UIKey | undefined,
  selectedId: UIKey | undefined,
  controllerIndex: number | undefined,
): number {
  const candidateIds = [
    selection?.focusedId,
    selection?.activeId,
    activeId,
    activeRowId,
    selection === undefined ? selectedId : undefined,
  ];
  if (rows.length <= MAX_DATA_GRID_ACTIVE_PROBE) {
    for (const candidateId of candidateIds) {
      if (candidateId === undefined || candidateId === null) continue;
      const index = rows.findIndex((row) => row.disabled !== true && sameKey(row.id, candidateId));
      if (index >= 0) return index;
    }
  }
  if (
    controllerIndex !== undefined &&
    Number.isSafeInteger(controllerIndex) &&
    controllerIndex >= 0
  ) {
    const controllerRow = rows[controllerIndex];
    if (controllerRow !== undefined && controllerRow.disabled !== true) return controllerIndex;
  }
  if (selection !== undefined) return -1;
  let firstEnabled = -1;
  for (let index = 0; index < Math.min(rows.length, MAX_DATA_GRID_ACTIVE_PROBE); index += 1) {
    const row = rows[index];
    if (row === undefined || row.disabled === true) continue;
    firstEnabled = firstEnabled < 0 ? index : firstEnabled;
    if (row.active === true || row.selected === true) return index;
  }
  return firstEnabled;
}

function controllerActiveIndex(
  controller: TableController | undefined,
  sourceStart: number,
): number | undefined {
  if (controller === undefined) return undefined;
  const index = controller.snapshot.activeIndex - sourceStart;
  return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

function dataGridVirtualWindow(
  rows: readonly DataGridRow[],
  activeIndex: number,
  materializedRows: number,
  sourceWindow: boolean,
): VirtualListWindow<DataGridRow> {
  const seenKeys = new Set<string>();
  const source: VirtualListDataSource<DataGridRow> = {
    count: rows.length,
    getKey: (index) => {
      const row = rows[index];
      if (row === undefined) throw new TypeError("DataGrid row is missing from its virtual source");
      const key = collectionActionKey("data-grid-virtual-row", row.id, index);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        return key;
      }
      return `${key}:${String(index)}`;
    },
    getItem: (index) => {
      const row = rows[index];
      if (row === undefined) throw new TypeError("DataGrid row is missing from its virtual source");
      return row;
    },
  };
  const list = new VirtualList({
    source,
    viewport: { columns: 1, rows: materializedRows },
    overscan: 0,
  });
  const activeRowsBefore = Math.floor(
    sourceWindow ? materializedRows / 2 : (materializedRows - 1) / 2,
  );
  const offset = activeIndex < 0 ? 0 : Math.max(0, activeIndex - activeRowsBefore);
  const materialized = list.scrollTo(offset);
  if (!materialized.ok) throw new TypeError("DataGrid rows exceed the shared virtual-list bounds");
  return materialized.value;
}

export function countEnabledRows(rows: readonly DataGridRow[]): number {
  return rows.reduce((count, row) => count + (row.disabled === true ? 0 : 1), 0);
}

export function validateDataGridRowAuthority(
  rows: readonly DataGridRow[] | undefined,
  source: DataGridSource | undefined,
  dataSource: DataGridSource | undefined,
  queryResource?: unknown,
): void {
  if (source !== undefined && dataSource !== undefined) {
    throw new TypeError("DataGrid source cannot be combined with dataSource");
  }
  if (rows !== undefined && (source !== undefined || dataSource !== undefined)) {
    throw new TypeError("DataGrid rows cannot be combined with source or dataSource");
  }
  if (queryResource !== undefined && (source !== undefined || dataSource !== undefined)) {
    throw new TypeError("DataGrid queryResource cannot be combined with source or dataSource");
  }
  if (rows !== undefined && queryResource !== undefined) {
    throw new TypeError("DataGrid rows cannot be combined with queryResource");
  }
}
