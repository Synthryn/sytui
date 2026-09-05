import type { UIChild, UIKey } from "@sytui/jsx";

import {
  boundedFilterQuery,
  boundedSortDirection as normalizeSortDirection,
  filterDataGridRows,
  sortDataGridRows,
} from "./data-grid-helpers.ts";
import type {
  DataGridCellRenderer,
  DataGridColumn,
  DataGridProps,
  DataGridRow,
} from "./data-grid-types.ts";
import type { DataGridQuerySnapshot } from "./data-grid-resource.ts";
import type { DataGridSource } from "./data-grid-source.ts";
import type { VirtualizedListSelectionState } from "./virtualized-list-selection.ts";

/** The two directions understood by both eager and source-backed grids. */
export type DataGridSortDirection = "ascending" | "descending";

/** A stable column-keyed ordering choice. */
export interface DataGridSortDescriptor {
  readonly columnId: string;
  readonly direction: DataGridSortDirection | "asc" | "desc";
}

/** A literal filter owned by the application and presented by the grid. */
export interface DataGridFilterDescriptor {
  readonly query: string;
  /** Omit to search row labels and every column. */
  readonly columnIds?: readonly string[];
  /** Short alias for a filter scoped to one column. */
  readonly columnId?: string;
}

export type DataGridSortInput =
  | DataGridSortDescriptor
  | readonly DataGridSortDescriptor[]
  | Readonly<{ readonly descriptors: readonly DataGridSortDescriptor[] }>
  | null;

export type DataGridFilterInput =
  | DataGridFilterDescriptor
  | readonly DataGridFilterDescriptor[]
  | Readonly<{ readonly descriptors: readonly DataGridFilterDescriptor[] }>
  | null;

/** Controlled state accepted by the grid and safe to retain across refreshes. */
export interface DataGridStateInput {
  readonly sort?: DataGridSortInput;
  readonly filter?: DataGridFilterInput;
  /** Aliases are useful when state is assembled from query controls. */
  readonly sorts?: readonly DataGridSortDescriptor[];
  readonly filters?: readonly DataGridFilterDescriptor[];
  readonly sortColumnId?: string;
  readonly sortDirection?: DataGridSortDescriptor["direction"];
  readonly filterQuery?: string;
  readonly filterColumnIds?: readonly string[];
  readonly activeId?: UIKey | null;
  readonly activeRowId?: UIKey | null;
  readonly focusedId?: UIKey | null;
  readonly selectedId?: UIKey | null;
  readonly selectedIds?: readonly UIKey[];
}

/** Canonical immutable state projected from the caller's descriptors. */
export interface DataGridState {
  readonly kind: "data-grid-state";
  readonly sort: DataGridSortDescriptor | null;
  readonly filter: DataGridFilterDescriptor | null;
  readonly sorts: readonly DataGridSortDescriptor[];
  readonly filters: readonly DataGridFilterDescriptor[];
  readonly activeId: UIKey | null;
  readonly focusedId: UIKey | null;
  readonly selectedId: UIKey | null;
  readonly selectedIds: readonly UIKey[];
}

/** Context passed to a caller-owned filter presentation hook. */
export interface DataGridFilterRenderContext {
  readonly query: string | undefined;
  readonly columnIds: readonly string[];
  /** All active filters in application order; scalar fields remain aliases. */
  readonly filters: readonly DataGridFilterDescriptor[];
  readonly matchingRowCount: number;
  readonly totalRowCount: number;
  readonly state: DataGridState;
}

/** Render a filter control, summary, or other caller-owned presentation part. */
export type DataGridFilterRenderer = (context: DataGridFilterRenderContext) => UIChild;

/** Transform an eager row snapshot in application code before it is rendered. */
export type DataGridRowsTransformer = (
  rows: readonly DataGridRow[],
  state: DataGridState,
) => readonly DataGridRow[];

/** Normalize descriptors without mutating the caller's state or column arrays. */
export function normalizeDataGridState(
  input: DataGridStateInput = {},
  columns: readonly DataGridColumn[] = [],
): DataGridState {
  const availableColumns =
    columns.length === 0 ? undefined : new Set(columns.map((column) => column.id));
  const sortDescriptors = normalizeSortDescriptors(
    input.sorts ?? input.sort,
    input.sortColumnId,
    input.sortDirection,
    availableColumns,
    columns,
  );
  const filterDescriptors = normalizeFilterDescriptors(
    input.filters ?? input.filter,
    input.filterQuery,
    input.filterColumnIds,
    availableColumns,
  );
  const selectedIds = normalizeSelectedIds(input.selectedIds, input.selectedId);
  const activeId = input.activeId ?? input.activeRowId ?? null;
  const focusedId = input.focusedId ?? activeId;
  return freezeState({
    activeId,
    filter: filterDescriptors[0] ?? null,
    filters: filterDescriptors,
    focusedId,
    selectedId: selectedIds[0] ?? null,
    selectedIds,
    sort: sortDescriptors[0] ?? null,
    sorts: sortDescriptors,
  });
}

/** Alias for callers that construct a state snapshot rather than normalize it. */
export const createDataGridState = normalizeDataGridState;

/**
 * Retain only identities still present in a refreshed row set. Sort/filter
 * descriptors remain keyed by column ID, so changing row order never resets
 * them and no source row object is modified.
 */
export function reconcileDataGridState(
  previous: DataGridState | DataGridStateInput,
  rows: readonly DataGridRow[],
  columns: readonly DataGridColumn[] = [],
): DataGridState {
  const normalized = normalizeDataGridState(previous, columns);
  const rowIds = new Set(rows.map((row) => String(row.id)));
  const selectedIds = normalized.selectedIds.filter((id) => rowIds.has(String(id)));
  const activeId = retainIdentity(normalized.activeId, rowIds);
  const focusedId = retainIdentity(normalized.focusedId, rowIds);
  return freezeState({
    ...normalized,
    activeId,
    focusedId,
    selectedId: selectedIds[0] ?? null,
    selectedIds: Object.freeze(selectedIds),
  });
}

/** Apply controlled state to eager rows; source-backed grids can forward it. */
export function applyDataGridState(
  rows: readonly DataGridRow[],
  columns: readonly DataGridColumn[],
  state: DataGridState,
): readonly DataGridRow[] {
  let transformed = rows;
  const filters = state.filters;
  if (filters.length > 0) {
    for (const filter of filters) {
      transformed = filterDataGridRows(
        transformed,
        columns,
        filter.query,
        filter.columnIds ?? (filter.columnId === undefined ? undefined : [filter.columnId]),
      );
    }
  } else if (state.filter !== null) {
    transformed = filterDataGridRows(
      transformed,
      columns,
      state.filter.query,
      state.filter.columnIds ??
        (state.filter.columnId === undefined ? undefined : [state.filter.columnId]),
    );
  }
  const sorts = state.sorts.length > 0 ? state.sorts : state.sort === null ? [] : [state.sort];
  for (let index = sorts.length - 1; index >= 0; index -= 1) {
    const sort = sorts[index];
    if (sort === undefined) continue;
    transformed = sortDataGridRows(
      transformed,
      columns,
      sort.columnId,
      normalizeSortDirection(sort.direction),
    );
  }
  return transformed;
}

export function eagerDataGridRows(
  rows: readonly DataGridRow[] | undefined,
  querySnapshot: DataGridQuerySnapshot | undefined,
  columns: readonly DataGridColumn[],
  state: DataGridState,
  transformRows?: DataGridRowsTransformer,
): readonly DataGridRow[] | undefined {
  if (querySnapshot !== undefined || rows === undefined) return rows;
  if (transformRows !== undefined) return transformRows(rows, state);
  return applyDataGridState(rows, columns, state);
}

export interface DataGridRowsInputOptions {
  readonly columns: readonly DataGridColumn[];
  readonly controller: DataGridProps["controller"];
  readonly dataSource: DataGridSource | undefined;
  readonly filterIds: readonly string[] | undefined;
  readonly filterQuery: string | undefined;
  readonly activeId: UIKey | undefined;
  readonly activeRowId: UIKey | undefined;
  readonly selectedId: UIKey | undefined;
  readonly rows: readonly DataGridRow[] | undefined;
  readonly sortColumn: string | undefined;
  readonly sortDirection: DataGridSortDirection | undefined;
  readonly source: DataGridSource | undefined;
  readonly querySnapshot: DataGridQuerySnapshot | undefined;
  readonly materializedRows: number;
  readonly queryOffset: number | undefined;
  readonly renderCell: DataGridCellRenderer | undefined;
  readonly selection: VirtualizedListSelectionState | undefined;
  readonly state: DataGridState;
}

export function dataGridRowsInput(options: DataGridRowsInputOptions) {
  const { querySnapshot, state } = options;
  const sourceOwned =
    querySnapshot !== undefined || options.source !== undefined || options.dataSource !== undefined;
  return {
    columns: options.columns,
    controller: options.controller,
    dataSource: options.dataSource,
    filterColumnIds: sourceOwned ? options.filterIds : undefined,
    filterQuery: sourceOwned ? options.filterQuery : undefined,
    filters: sourceOwned ? options.state.filters : undefined,
    activeId: options.activeId ?? state.activeId ?? undefined,
    activeRowId: options.activeRowId ?? state.activeId ?? undefined,
    selectedId: options.selectedId ?? state.selectedId ?? undefined,
    rows: options.rows,
    sortColumnId: sourceOwned ? options.sortColumn : undefined,
    sortDirection: sourceOwned ? options.sortDirection : undefined,
    sorts: sourceOwned ? options.state.sorts : undefined,
    source: options.source,
    querySnapshot,
    materializedRows: options.materializedRows,
    queryOffset: options.queryOffset,
    renderCell: options.renderCell,
    selection: options.selection,
  };
}

export interface DataGridDisplayState {
  readonly filterQuery: string | undefined;
  readonly filters: readonly DataGridFilterDescriptor[];
  readonly selectedId: UIKey | undefined;
  readonly sortColumnId: string | undefined;
  readonly sortDirection: DataGridSortDirection | undefined;
  readonly sorts: readonly DataGridSortDescriptor[];
  readonly state: DataGridState;
}

export function dataGridDisplayState(
  query: DataGridQuerySnapshot["query"],
  state: DataGridState,
  columns: readonly DataGridColumn[] = [],
): DataGridDisplayState {
  if (query === undefined) {
    return {
      filterQuery: state.filter?.query,
      filters: state.filters,
      selectedId: state.selectedId ?? undefined,
      sortColumnId: state.sort?.columnId,
      sortDirection: normalizeSortDirection(state.sort?.direction),
      sorts: state.sorts,
      state,
    };
  }
  const queryState = normalizeDataGridState(
    {
      activeId: query.activeId,
      activeRowId: query.activeRowId,
      ...(query.filters !== undefined
        ? { filters: query.filters }
        : query.filterQuery === undefined
          ? {}
          : {
              filter: {
                columnIds: query.filterColumnIds,
                query: query.filterQuery,
              },
            }),
      selectedId: query.selectedId,
      ...(query.sorts !== undefined
        ? { sorts: query.sorts }
        : query.sortColumnId === undefined || query.sortDirection === undefined
          ? {}
          : {
              sort: {
                columnId: query.sortColumnId,
                direction: query.sortDirection,
              },
            }),
    },
    columns,
  );
  return {
    filterQuery: queryState.filter?.query,
    filters: queryState.filters,
    selectedId: queryState.selectedId ?? undefined,
    sortColumnId: queryState.sort?.columnId,
    sortDirection: normalizeSortDirection(queryState.sort?.direction),
    sorts: queryState.sorts,
    state: queryState,
  };
}

function normalizeSortDescriptors(
  input: DataGridSortInput | readonly DataGridSortDescriptor[] | undefined,
  legacyColumnId: string | undefined,
  legacyDirection: DataGridSortDescriptor["direction"] | undefined,
  availableColumns: ReadonlySet<string> | undefined,
  columns: readonly DataGridColumn[],
): readonly DataGridSortDescriptor[] {
  const candidates = sortCandidates(input);
  if (candidates.length === 0 && legacyColumnId !== undefined) {
    candidates.push({ columnId: legacyColumnId, direction: legacyDirection ?? "ascending" });
  }
  const normalized: DataGridSortDescriptor[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!isRecord(candidate) || typeof candidate.columnId !== "string") continue;
    const columnId = candidate.columnId.trim();
    const direction = normalizeSortDirection(candidate.direction);
    const column = columns.find((entry) => entry.id === columnId);
    if (
      columnId.length === 0 ||
      direction === undefined ||
      (availableColumns !== undefined && !availableColumns.has(columnId)) ||
      (column !== undefined && column.sortable === false) ||
      seen.has(columnId)
    )
      continue;
    seen.add(columnId);
    normalized.push(Object.freeze({ columnId, direction }));
  }
  return Object.freeze(normalized);
}

function normalizeFilterDescriptors(
  input: DataGridFilterInput | readonly DataGridFilterDescriptor[] | undefined,
  legacyQuery: string | undefined,
  legacyColumnIds: readonly string[] | undefined,
  availableColumns: ReadonlySet<string> | undefined,
): readonly DataGridFilterDescriptor[] {
  const candidates = filterCandidates(input);
  if (candidates.length === 0 && legacyQuery !== undefined) {
    candidates.push({ query: legacyQuery, columnIds: legacyColumnIds });
  }
  const normalized: DataGridFilterDescriptor[] = [];
  for (const candidate of candidates) {
    if (!isRecord(candidate) || typeof candidate.query !== "string") continue;
    const query = boundedFilterQuery(candidate.query);
    if (query === undefined) continue;
    const sourceIds =
      candidate.columnIds ??
      (typeof candidate.columnId === "string" ? [candidate.columnId] : undefined);
    const columnIds =
      sourceIds === undefined
        ? undefined
        : Object.freeze(
            sourceIds.filter(
              (columnId): columnId is string =>
                typeof columnId === "string" &&
                (availableColumns === undefined || availableColumns.has(columnId)),
            ),
          );
    normalized.push(
      Object.freeze({
        query,
        ...(columnIds === undefined ? {} : { columnIds }),
      }),
    );
  }
  return Object.freeze(normalized);
}

function sortCandidates(
  input: DataGridSortInput | readonly DataGridSortDescriptor[] | undefined,
): DataGridSortDescriptor[] {
  if (input === undefined || input === null) return [];
  if (isUnknownArray(input)) return input.filter(isSortDescriptor);
  if (isRecord(input) && isUnknownArray(input.descriptors)) {
    return input.descriptors.filter(isSortDescriptor);
  }
  return isSortDescriptor(input) ? [input] : [];
}

function filterCandidates(
  input: DataGridFilterInput | readonly DataGridFilterDescriptor[] | undefined,
): DataGridFilterDescriptor[] {
  if (input === undefined || input === null) return [];
  if (isUnknownArray(input)) return input.filter(isFilterDescriptor);
  if (isRecord(input) && isUnknownArray(input.descriptors)) {
    return input.descriptors.filter(isFilterDescriptor);
  }
  return isFilterDescriptor(input) ? [input] : [];
}

function normalizeSelectedIds(
  selectedIds: readonly UIKey[] | undefined,
  selectedId: UIKey | null | undefined,
): readonly UIKey[] {
  const candidates =
    selectedIds ?? (selectedId === undefined || selectedId === null ? [] : [selectedId]);
  const seen = new Set<string>();
  const normalized: UIKey[] = [];
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    const key = String(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(candidate);
  }
  return Object.freeze(normalized);
}

function retainIdentity(identity: UIKey | null, rowIds: ReadonlySet<string>): UIKey | null {
  return identity === null || !rowIds.has(String(identity)) ? null : identity;
}

function freezeState(input: Omit<DataGridState, "kind">): DataGridState {
  return Object.freeze({ kind: "data-grid-state" as const, ...input });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isSortDescriptor(value: unknown): value is DataGridSortDescriptor {
  return isRecord(value) && typeof value.columnId === "string" && "direction" in value;
}

function isFilterDescriptor(value: unknown): value is DataGridFilterDescriptor {
  return isRecord(value) && typeof value.query === "string";
}
