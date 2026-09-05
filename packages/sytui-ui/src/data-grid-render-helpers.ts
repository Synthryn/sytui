import type { UIChild, UIElement, UIKey } from "@sytui/jsx";

import {
  collectionActionId,
  collectionActionKey,
  sameKey,
  scopedElement,
  scopedNodeId,
} from "./component-utils.ts";
import { boundedTableCount } from "./composite-window.ts";
import { responsiveMode } from "./catalogue/shell-policy.ts";
import type { matchingSelectionSnapshot } from "./controllers.ts";
import { boundedSortDirection } from "./data-grid-helpers.ts";
import type { DataGridQuerySnapshot } from "./data-grid-resource.ts";
import {
  resolveDataGridColumns,
  type DataGridColumnDefinition,
  type DataGridColumnLayout,
  type DataGridColumnModel,
  type DataGridColumnState,
  type DataGridColumnStateInput,
} from "./data-grid-columns.ts";
import type { DataGridRow } from "./data-grid-types.ts";
import {
  normalizeDataGridState,
  type DataGridFilterRenderer,
  type DataGridState,
  type DataGridStateInput,
} from "./data-grid-state.ts";
import { FailureState, LoadingState } from "./states.ts";

const MIN_WIDE_COLUMN_WIDTH = 10;

/** Keep the grid header and each materialized row below the scene budget. */
export const MAX_DATA_GRID_MATERIALIZED_ROWS = 512;

export function boundedDataGridMaterializedRows(
  requestedRows: number | undefined,
  columnCount: number,
): number {
  return Math.min(MAX_DATA_GRID_MATERIALIZED_ROWS, boundedTableCount(requestedRows, columnCount));
}

export function dataGridNeedsStacking(viewportColumns: number, columnCount: number): boolean {
  return (
    responsiveMode(viewportColumns) === "narrow" ||
    columnCount > Math.max(1, Math.floor(viewportColumns / MIN_WIDE_COLUMN_WIDTH))
  );
}

export function activeDataGridQuery(
  snapshot: DataGridQuerySnapshot | undefined,
): DataGridQuerySnapshot["query"] {
  if (snapshot === undefined) return undefined;
  if (snapshot.kind === "loading" || snapshot.kind === "error") {
    return snapshot.retainedQuery ?? snapshot.query;
  }
  return snapshot.query;
}

export function dataGridStateFromProps(
  props: DataGridStateInput & { readonly state?: DataGridState | DataGridStateInput },
  columns: readonly DataGridColumnDefinition[],
): DataGridState {
  return normalizeDataGridState(
    props.state ?? {
      filter: props.filter,
      filterColumnIds: props.filterColumnIds,
      filterQuery: props.filterQuery,
      filters: props.filters,
      activeId: props.activeId,
      activeRowId: props.activeRowId,
      selectedId: props.selectedId,
      sort: props.sort,
      sortColumnId: props.sortColumnId,
      sortDirection: props.sortDirection,
      sorts: props.sorts,
    },
    columns,
  );
}

export function dataGridDescriptorValues(state: DataGridState): {
  readonly filterIds: readonly string[] | undefined;
  readonly filterQuery: string | undefined;
  readonly sortColumn: string | undefined;
  readonly sortDirection: "ascending" | "descending" | undefined;
} {
  return {
    filterIds: state.filter?.columnIds,
    filterQuery: state.filter?.query,
    sortColumn: state.sort?.columnId,
    sortDirection: boundedSortDirection(state.sort?.direction),
  };
}

export function dataGridFilterPresentation(
  filterContent: UIChild | undefined,
  renderFilter: DataGridFilterRenderer | undefined,
  state: DataGridState,
  matchingRowCount: number,
  totalRowCount: number,
): readonly UIChild[] {
  const presentation: UIChild[] = [];
  if (filterContent !== undefined) presentation.push(filterContent);
  if (renderFilter !== undefined) {
    presentation.push(
      renderFilter({
        columnIds: state.filter?.columnIds ?? [],
        filters: state.filters,
        matchingRowCount,
        query: state.filter?.query,
        state,
        totalRowCount,
      }),
    );
  }
  return Object.freeze(presentation);
}

export function dataGridLifecycleState(
  snapshot: DataGridQuerySnapshot | undefined,
  label: string,
  loadingLabel: string,
  errorLabel: string,
): UIElement | undefined {
  if (snapshot?.kind === "loading") {
    return LoadingState({ label: `${label} status`, message: loadingLabel });
  }
  if (snapshot?.kind === "error") {
    return FailureState({
      label: `${label} status`,
      message: errorLabel,
      description: snapshot.error,
    });
  }
  return undefined;
}

export function dataGridColumnHeaderIds(
  headerId: UIKey | undefined,
  columns: readonly DataGridColumnLayout[],
): readonly (UIKey | undefined)[] {
  return columns.map((column) =>
    scopedNodeId(headerId, "data-grid-column", column.id, column.sourceIndex),
  );
}

export function scopedDataGridColumnHeader(
  element: UIElement,
  id: UIKey | undefined,
  column: DataGridColumnLayout,
): UIElement {
  return id === undefined
    ? scopedElement(element, undefined, "data-grid-column", column.id, column.sourceIndex)
    : element;
}

export function scopedDataGridHeader(element: UIElement, id: UIKey | undefined): UIElement {
  return id === undefined
    ? scopedElement(element, undefined, "data-grid-header", "header", 0)
    : element;
}

export function dataGridRowActionId(
  ownerId: UIKey | undefined,
  rowId: UIKey | undefined,
  index: number,
): UIKey | undefined {
  return ownerId === undefined
    ? undefined
    : collectionActionId(ownerId, "data-grid-row", rowId, index);
}

export function dataGridRowActionKey(
  ownerId: UIKey | undefined,
  rowId: UIKey | undefined,
  index: number,
): UIKey | undefined {
  return ownerId === undefined ? collectionActionKey("data-grid-row", rowId, index) : undefined;
}

export function resolveDataGridRenderColumns(
  columns: readonly DataGridColumnDefinition[],
  rows: readonly DataGridRow[],
  viewportColumns: number,
  model: DataGridColumnModel | undefined,
  state: DataGridColumnState | DataGridColumnStateInput | undefined,
  initialState: DataGridColumnStateInput | undefined,
): readonly DataGridColumnLayout[] {
  return resolveDataGridColumns(columns, {
    rows,
    state: model?.state ?? state ?? initialState,
    viewportColumns,
  });
}

export function dataGridActiveScrollOffset(
  totalRows: number,
  start: number,
  end: number,
  activeIndex: number,
  compact: boolean,
  columnCount: number,
  revealWhenAllMaterialized: boolean,
): number {
  const visible =
    activeIndex >= 0 &&
    activeIndex >= start &&
    activeIndex < end &&
    activeIndex < totalRows &&
    (revealWhenAllMaterialized || totalRows > end - start);
  if (!visible) return 0;
  const rowHeight = compact ? Math.max(1, columnCount) : 1;
  const offset = (compact ? Math.max(1, columnCount) : 1) + (activeIndex - start) * rowHeight;
  return Number.isSafeInteger(offset) ? Math.max(0, Math.min(1_000_000, offset)) : 1_000_000;
}

export function selectedDataGridRowLabel(
  rows: readonly DataGridRow[],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  selectedId: UIKey | undefined,
): string | undefined {
  const index =
    selection?.selectedIndices[0] ??
    (selectedId === undefined ? rows.findIndex((row) => row.selected === true) : -1);
  const indexed = index >= 0 ? rows[index] : undefined;
  if (indexed !== undefined && indexed.disabled !== true)
    return indexed.label ?? String(indexed.id);
  const identified =
    selectedId === undefined
      ? undefined
      : rows.find((candidate) => sameKey(candidate.id, selectedId));
  return identified === undefined || identified.disabled === true
    ? undefined
    : (identified.label ?? String(identified.id));
}
