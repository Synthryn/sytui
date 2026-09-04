import type { CatalogueComponent } from "./component-types.ts";
import {
  createViewportElement,
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UICommonProps,
  type UIChild,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import type {
  DataGridCellRenderer,
  DataGridColumn,
  DataGridProps,
  DataGridRow,
} from "./data-grid-types.ts";
import type { DataGridQuerySnapshot } from "./data-grid-resource.ts";
import type { matchingSelectionSnapshot } from "./controllers.ts";
import {
  dataGridDisplayState,
  dataGridRowsInput,
  eagerDataGridRows,
  normalizeDataGridState,
  type DataGridState,
} from "./data-grid-state.ts";
import {
  disableBindings,
  cells,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeCollectionLabel,
  cellLayout,
  cleanProps,
  collectionActionId,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { boundedTableCount } from "./composite-window.ts";
import { responsiveMode, boundedColumns, suffixedId } from "./catalogue/shell-policy.ts";
import { Text } from "./controls.ts";
import { FailureState, LoadingState } from "./states.ts";
import {
  boundedDataGridOffset,
  boundedSortDirection,
  dataGridValue,
  MAX_DATA_GRID_COLUMNS,
} from "./data-grid-helpers.ts";
import {
  countEnabledRows,
  materializeDataGridRows,
  validateDataGridRowAuthority,
  type DataGridRowsState,
} from "./data-grid-query.ts";
import { cellLayoutForColumn, renderDataGridRowCell } from "./data-grid-cell.ts";

export { MAX_DATA_GRID_COLUMNS } from "./data-grid-helpers.ts";
export type {
  DataGridCell,
  DataGridCellContext,
  DataGridCellMap,
  DataGridCellRenderer,
  DataGridCellValue,
  DataGridColumn,
  DataGridProps,
  DataGridRichCell,
  DataGridRow,
} from "./data-grid-types.ts";
export type {
  DataGridFilterDescriptor,
  DataGridFilterInput,
  DataGridFilterRenderContext,
  DataGridFilterRenderer,
  DataGridRowsTransformer,
  DataGridSortDescriptor,
  DataGridSortInput,
  DataGridState,
  DataGridStateInput,
} from "./data-grid-state.ts";

/** Keep the grid header and each materialized row below the scene budget. */
export const MAX_DATA_GRID_MATERIALIZED_ROWS = 512;
export const DEFAULT_DATA_GRID_MATERIALIZED_ROWS = 16;
/** Keep comparison work bounded when a caller supplies an unbounded data set. */
const MIN_WIDE_COLUMN_WIDTH = 10;

export const DataGrid: CatalogueComponent<DataGridProps> = (props: DataGridProps): UIElement =>
  props.viewportColumns === undefined
    ? createViewportElement(
        ({ viewport }) => renderDataGrid({ ...props, viewportColumns: viewport.columns }),
        undefined,
        props.id,
        renderDataGrid({ ...props, viewportColumns: boundedColumns(undefined) }),
      )
    : renderDataGrid(props);

function renderDataGrid(props: DataGridProps): UIElement {
  const {
    children,
    columns: sourceColumns,
    rows: suppliedRows,
    source,
    dataSource,
    queryResource,
    viewportColumns,
    sortCommandId = "data-grid.sort",
    renderFilter,
    filterContent,
    transformRows,
    renderCell,
    offsetColumn = 0,
    queryOffset,
    sourceOffset,
    offsetRow,
    selectedId,
    activeId,
    activeRowId,
    maxMaterializedRows,
    maxVisibleRows,
    maxVisibleItems,
    rowCommandId = "data-grid.select",
    emptyLabel = "no rows",
    loadingLabel = "loading rows...",
    errorLabel = "rows unavailable",
    label = "data grid",
    navigation = true,
    controller,
    bindings,
    ...rest
  } = props;
  validateDataGridRowAuthority(suppliedRows, source, dataSource, queryResource);
  const columns = sourceColumns.slice(0, MAX_DATA_GRID_COLUMNS);
  const filterSortState = dataGridStateFromProps(props, columns);
  const descriptors = dataGridDescriptorValues(filterSortState);
  const viewportWidth = boundedColumns(viewportColumns);
  const requestedRows = maxMaterializedRows ?? maxVisibleRows ?? maxVisibleItems;
  const materializedRows = Math.min(
    MAX_DATA_GRID_MATERIALIZED_ROWS,
    boundedTableCount(requestedRows, columns.length),
  );
  const querySnapshot = queryResource?.snapshot;
  const query = activeDataGridQuery(querySnapshot);
  const eagerRows = eagerDataGridRows(
    suppliedRows,
    querySnapshot,
    columns,
    filterSortState,
    transformRows,
  );
  const state = materializeDataGridRows(
    dataGridRowsInput({
      columns,
      controller,
      dataSource,
      filterIds: descriptors.filterIds,
      filterQuery: descriptors.filterQuery,
      activeId,
      activeRowId,
      selectedId,
      rows: eagerRows,
      sortColumn: descriptors.sortColumn,
      sortDirection: descriptors.sortDirection,
      source,
      querySnapshot,
      materializedRows,
      queryOffset: queryOffset ?? sourceOffset ?? offsetRow,
      renderCell,
      state: filterSortState,
    }),
  );
  const displayState = dataGridDisplayState(query, filterSortState);
  return renderDataGridContent({
    children,
    columns,
    emptyLabel,
    filterQuery: displayState.filterQuery,
    querySnapshot,
    label,
    navigation,
    offsetColumn,
    rest,
    rowCommandId,
    sortColumnId: displayState.sortColumnId,
    sortCommandId,
    sortDirection: displayState.sortDirection,
    state,
    bindings,
    requestedRows,
    renderCell,
    selectedId: displayState.selectedId,
    viewportWidth,
    loadingLabel,
    errorLabel,
    filterContent,
    renderFilter,
    filterState: filterSortState,
    sourceRowCount: suppliedRows?.length,
  });
}

function dataGridStateFromProps(
  props: DataGridProps,
  columns: readonly DataGridColumn[],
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

function dataGridDescriptorValues(state: DataGridState): {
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

function activeDataGridQuery(
  snapshot: DataGridQuerySnapshot | undefined,
): DataGridQuerySnapshot["query"] {
  if (snapshot === undefined) return undefined;
  if (snapshot.kind === "loading" || snapshot.kind === "error") {
    return snapshot.retainedQuery ?? snapshot.query;
  }
  return snapshot.query;
}

interface DataGridContentOptions {
  readonly children: DataGridProps["children"];
  readonly columns: readonly DataGridColumn[];
  readonly emptyLabel: string;
  readonly filterQuery: string | undefined;
  readonly querySnapshot: DataGridQuerySnapshot | undefined;
  readonly label: string;
  readonly navigation: boolean;
  readonly offsetColumn: number;
  readonly rest: UICommonProps;
  readonly rowCommandId: string;
  readonly sortColumnId: string | undefined;
  readonly sortCommandId: string;
  readonly sortDirection: "ascending" | "descending" | undefined;
  readonly state: DataGridRowsState;
  readonly bindings: DataGridProps["bindings"];
  readonly requestedRows: number | undefined;
  readonly renderCell: DataGridCellRenderer | undefined;
  readonly selectedId: UIKey | undefined;
  readonly viewportWidth: number;
  readonly loadingLabel: string;
  readonly errorLabel: string;
  readonly filterContent: DataGridProps["filterContent"];
  readonly renderFilter: DataGridProps["renderFilter"];
  readonly filterState: DataGridState;
  readonly sourceRowCount: number | undefined;
}

function renderDataGridContent(options: DataGridContentOptions): UIElement {
  const {
    children,
    columns,
    emptyLabel,
    filterQuery,
    querySnapshot,
    label,
    navigation,
    offsetColumn,
    rest,
    rowCommandId,
    sortColumnId,
    sortCommandId,
    sortDirection,
    state,
    bindings,
    requestedRows,
    renderCell,
    selectedId,
    viewportWidth,
    loadingLabel,
    errorLabel,
    filterContent,
    renderFilter,
    filterState,
    sourceRowCount,
  } = options;
  const enabledCount = countEnabledRows(state.visibleSourceRows);
  const surfaceDisabled =
    (filterQuery === undefined && enabledCount === 0) || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const headerId = suffixedId(rest.id, "header");
  const compact = dataGridNeedsStacking(viewportWidth, columns.length);
  const header = dataGridHeader(
    label,
    columns,
    compact,
    headerId,
    sortColumnId,
    sortDirection,
    sortCommandId,
    surfaceDisabled,
  );
  const filterPresentation = dataGridFilterPresentation(
    filterContent,
    renderFilter,
    filterState,
    state.visibleSourceRows.length,
    sourceRowCount ?? state.totalCount,
  );
  const rowChildren = dataGridRows({
    columns,
    compact,
    enabledCount,
    label,
    navigation,
    range: state.range,
    rowCommandId,
    rows: state.visibleSourceRows,
    selectedId,
    selection: state.selection,
    activeIndex: state.activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
    ownerId: rest.id,
    rowKeys: state.visibleRowKeys,
    renderCell,
  });
  const gridValue = dataGridValue(
    selectedDataGridRowLabel(state.visibleSourceRows, state.selection, selectedId),
    activeCollectionLabel(state.visibleSourceRows, state.activeIndex),
    emptyLabel,
    filterQuery,
    state.totalCount,
  );
  const lifecycle = dataGridLifecycleState(querySnapshot, label, loadingLabel, errorLabel);
  const scrollOffset = dataGridActiveScrollOffset(
    state.totalCount,
    state.sourceStart,
    state.sourceStart + state.visibleSourceRows.length,
    state.sourceActiveIndex ?? state.activeIndex + state.sourceStart,
    compact,
    columns.length,
    requestedRows !== undefined,
  );
  return renderDataGridSurface({
    children,
    emptyLabel,
    gridValue,
    header,
    headerId,
    label,
    offsetColumn,
    rest,
    rowChildren,
    scrollOffset,
    surfaceDisabled,
    filterPresentation,
    visibleStart: state.range.start,
    visibleRows: state.visibleSourceRows.slice(state.range.start, state.range.end),
    visibleRowKeys: state.visibleRowKeys,
    ownerId: rest.id,
    lifecycle,
  });
}

interface DataGridSurfaceOptions {
  readonly children: DataGridProps["children"];
  readonly emptyLabel: string;
  readonly gridValue: string;
  readonly header: UIElement;
  readonly headerId: UIKey | undefined;
  readonly label: string;
  readonly offsetColumn: number;
  readonly rest: UICommonProps;
  readonly rowChildren: readonly UIElement[];
  readonly scrollOffset: number;
  readonly surfaceDisabled: boolean;
  readonly visibleStart: number;
  readonly visibleRows: readonly DataGridRow[];
  readonly visibleRowKeys: readonly (UIKey | undefined)[];
  readonly ownerId: UIKey | undefined;
  readonly lifecycle: UIElement | undefined;
  readonly filterPresentation: readonly UIChild[];
}

function renderDataGridSurface(options: DataGridSurfaceOptions): UIElement {
  const {
    children,
    emptyLabel,
    gridValue,
    header,
    headerId,
    label,
    offsetColumn,
    rest,
    rowChildren,
    scrollOffset,
    surfaceDisabled,
    visibleStart,
    visibleRows,
    visibleRowKeys,
    ownerId,
    lifecycle,
    filterPresentation,
  } = options;
  return NativeScrollArea(
    cleanProps({
      ...rest,
      label,
      offsetColumn: boundedDataGridOffset(offsetColumn),
      offsetRow: scrollOffset,
      children: [
        ...filterPresentation,
        header,
        ...(rowChildren.length === 0
          ? [lifecycle ?? Text({ text: emptyLabel, tone: "muted" })]
          : rowChildren),
        ...(rowChildren.length > 0 && lifecycle !== undefined ? [lifecycle] : []),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeInteraction(
        mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
        {
          disabled: surfaceDisabled,
          focusable: false,
        },
      ),
      semantics: withRole(
        withRelationships({ ...rest.semantics, value: rest.semantics?.value ?? gridValue }, [
          ...(headerId === undefined ? [] : [headerId]),
          ...visibleRows
            .map((_, offset) =>
              scopedNodeId(
                ownerId,
                "data-grid-row",
                visibleRowKeys[visibleStart + offset],
                visibleStart + offset,
              ),
            )
            .filter((id): id is NonNullable<typeof id> => id !== undefined),
        ]),
        "grid",
        label,
      ),
    }),
  );
}

function dataGridFilterPresentation(
  filterContent: DataGridProps["filterContent"],
  renderFilter: DataGridProps["renderFilter"],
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
        matchingRowCount,
        query: state.filter?.query,
        state,
        totalRowCount,
      }),
    );
  }
  return Object.freeze(presentation);
}

function dataGridLifecycleState(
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

interface DataGridRowsOptions {
  readonly columns: readonly DataGridColumn[];
  readonly compact: boolean;
  readonly enabledCount: number;
  readonly label: string;
  readonly navigation: boolean;
  readonly range: Readonly<{ readonly start: number; readonly end: number }>;
  readonly rowCommandId: string;
  readonly rows: readonly DataGridRow[];
  readonly rowKeys: readonly (UIKey | undefined)[];
  readonly selectedId: UIKey | undefined;
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly activeIndex: number;
  readonly routedBindings: DataGridProps["bindings"];
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
  readonly ownerId: UIKey | undefined;
  readonly renderCell: DataGridCellRenderer | undefined;
}

function dataGridRows(options: DataGridRowsOptions): readonly UIElement[] {
  const {
    columns,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows,
    rowKeys,
    selectedId,
    selection,
    activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
    ownerId,
    renderCell,
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const rowKey = rowKeys[index];
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowLabel = row.label ?? `row ${String(row.id)}`;
    const rowCellIds = columns.map((_, columnIndex) => cellId(ownerId, rowKey, index, columnIndex));
    const rowNodeId = scopedNodeId(ownerId, "data-grid-row", rowKey, index);
    const rowCells = columns.map((column, columnIndex) =>
      renderDataGridRowCell({
        row,
        column,
        columnIndex,
        columnCount: columns.length,
        compact,
        compactWidth: viewportWidth,
        selected,
        ids: rowCellIds,
        rowNodeId,
        renderer: renderCell,
        rowIndex: index,
      }),
    );
    return scopedView(
      cleanProps({
        label: rowLabel,
        children: rowCells,
        style: mergeInteraction(
          mergeLayout(undefined, {
            direction: compact ? "column" : "row",
            height: cells(compact ? Math.max(1, columns.length) : 1),
            overflow: "clip",
          }),
          {
            disabled,
            focusable: !disabled && index === activeIndex,
          },
        ),
        semantics: withRole(
          withRelationships(
            withSelection({ value: String(row.id) }, selected, disabled),
            rowCellIds.filter((id): id is NonNullable<typeof id> => id !== undefined),
          ),
          "row",
          rowLabel,
        ),
        bindings: [
          ...(index === activeIndex && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            row.commandId ?? rowCommandId,
            `select ${rowLabel}`,
            disabled,
            ["Enter", " "],
            collectionActionId(ownerId, "data-grid-row", rowKey, index),
          ),
          ...(navigation && enabledCount > 0 && index === activeIndex
            ? selectionNavigationBindings(label, disabled)
            : []),
        ],
      }),
      ownerId,
      "data-grid-row",
      rowKey,
      index,
    );
  });
}

function dataGridNeedsStacking(viewportColumns: number, columnCount: number): boolean {
  if (responsiveMode(viewportColumns) === "narrow") return true;
  return columnCount > Math.max(1, Math.floor(viewportColumns / MIN_WIDE_COLUMN_WIDTH));
}

function dataGridHeaderCell(
  column: DataGridColumn,
  id: UIKey | undefined,
  layout: ReturnType<typeof cellLayout>,
  headerId: UIKey | undefined,
  sortColumnId: string | undefined,
  sortDirection: "ascending" | "descending" | undefined,
  sortCommandId: string,
  surfaceDisabled: boolean,
): UIElement {
  const sortable = column.sortable !== false && !surfaceDisabled;
  const sorted = sortColumnId === column.id && sortDirection !== undefined;
  const sortLabel = sorted ? `${column.label} [${sortDirection}]` : column.label;
  const semantics = withRole(
    withRelationships(
      {
        ...(!sorted ? {} : { value: `sorted ${sortDirection}` }),
        ...(surfaceDisabled ? { state: { disabled: true } } : {}),
      },
      headerId === undefined ? [] : [headerId],
    ),
    "columnheader",
    column.label,
  );
  return Text({
    ...(id === undefined ? {} : { id }),
    text: sortLabel,
    style: mergeInteraction(mergeLayout(undefined, layout), {
      disabled: surfaceDisabled,
      focusable: sortable,
    }),
    ...(sortable
      ? {
          bindings: actionBindings(
            sortCommandId,
            `sort by ${column.label}`,
            surfaceDisabled,
            ["Enter", " "],
            collectionActionId(headerId, "data-grid-column", column.id, 0, "sort"),
          ),
        }
      : {}),
    semantics,
  });
}

function dataGridHeader(
  label: string,
  columns: readonly DataGridColumn[],
  compact: boolean,
  headerId: UIKey | undefined,
  sortColumnId: string | undefined,
  sortDirection: "ascending" | "descending" | undefined,
  sortCommandId: string,
  surfaceDisabled: boolean,
): UIElement {
  const headerCellIds = columns.map((_, columnIndex) =>
    headerId === undefined ? undefined : suffixedId(headerId, `cell-${String(columnIndex)}`),
  );
  const headerRelationships = headerCellIds.filter((id): id is UIKey => id !== undefined);
  if (!compact) {
    return NativeView(
      cleanProps({
        ...(headerId === undefined ? {} : { id: headerId }),
        label: `${label} columns`,
        children: columns.map((column, columnIndex) =>
          dataGridHeaderCell(
            column,
            headerCellIds[columnIndex],
            cellLayoutForColumn(column, columns.length, false),
            headerId,
            sortColumnId,
            sortDirection,
            sortCommandId,
            surfaceDisabled,
          ),
        ),
        style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
        semantics: withRole(
          withRelationships(undefined, headerRelationships),
          "row",
          `${label} columns`,
        ),
      }),
    );
  }
  const compactHeaderCells = columns.map((column, columnIndex) =>
    dataGridHeaderCell(
      column,
      headerCellIds[columnIndex],
      cellLayoutForColumn(column, 1, true),
      headerId,
      sortColumnId,
      sortDirection,
      sortCommandId,
      surfaceDisabled,
    ),
  );
  return NativeView(
    cleanProps({
      ...(headerId === undefined ? {} : { id: headerId }),
      label: `${label} records`,
      children:
        compactHeaderCells.length === 0
          ? [
              Text({
                text: "no fields",
                tone: "muted",
                style: mergeLayout(undefined, cellLayout(1)),
              }),
            ]
          : compactHeaderCells,
      style: mergeLayout(undefined, {
        direction: "column",
        height: cells(Math.max(1, columns.length)),
        overflow: "clip",
      }),
      semantics: withRole(
        withRelationships(undefined, headerRelationships),
        "row",
        `${label} records`,
      ),
    }),
  );
}

function cellId(
  ownerId: UIKey | undefined,
  rowKey: UIKey | undefined,
  rowIndex: number,
  columnIndex: number,
): UIKey | undefined {
  const cellKey =
    rowKey === undefined
      ? `index-${String(rowIndex)}:${String(columnIndex)}`
      : `${String(rowKey)}:${String(columnIndex)}`;
  return scopedNodeId(ownerId, "data-grid-cell", cellKey, rowIndex);
}

function dataGridActiveScrollOffset(
  totalRows: number,
  start: number,
  end: number,
  activeIndex: number,
  compact: boolean,
  columnCount: number,
  revealWhenAllMaterialized: boolean,
): number {
  if (
    activeIndex < 0 ||
    activeIndex < start ||
    activeIndex >= end ||
    activeIndex >= totalRows ||
    (!revealWhenAllMaterialized && totalRows <= end - start)
  ) {
    return 0;
  }
  const rowHeight = compact ? Math.max(1, columnCount) : 1;
  const offset = (compact ? Math.max(1, columnCount) : 1) + (activeIndex - start) * rowHeight;
  return Number.isSafeInteger(offset) ? Math.max(0, Math.min(1_000_000, offset)) : 1_000_000;
}

function selectedDataGridRowLabel(
  rows: readonly DataGridRow[],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  selectedId: UIKey | undefined,
): string | undefined {
  const index =
    selection?.selectedIndices[0] ??
    (selectedId === undefined ? rows.findIndex((row) => row.selected === true) : -1);
  if (index >= 0) {
    const row = rows[index];
    if (row !== undefined && row.disabled !== true) return row.label ?? String(row.id);
  }
  if (selectedId !== undefined) {
    const row = rows.find((candidate) => sameKey(candidate.id, selectedId));
    if (row !== undefined && row.disabled !== true) return row.label ?? String(row.id);
  }
  return undefined;
}
