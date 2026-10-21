import type { CatalogueComponent } from "./component-types.ts";
import {
  createViewportElement,
  ScrollArea as NativeScrollArea,
  type UICommonProps,
  type UIChild,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import type {
  DataGridCellRenderer,
  DataGridProps as DataGridTypesProps,
  DataGridRow,
} from "./data-grid-types.ts";
import {
  dataGridColumnRegions,
  type DataGridColumnDefinition,
  type DataGridColumnLayout,
  type DataGridColumnModel,
  type DataGridColumnRegions,
  type DataGridColumnState,
  type DataGridColumnStateInput,
} from "./data-grid-columns.ts";
import type { DataGridQuerySnapshot } from "./data-grid-resource.ts";
import {
  dataGridDisplayState,
  dataGridRowsInput,
  eagerDataGridRows,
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
  cleanProps,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { boundedColumns, suffixedId } from "./catalogue/shell-policy.ts";
import { Text } from "./controls.ts";
import {
  boundedDataGridOffset,
  dataGridValue,
  MAX_DATA_GRID_COLUMNS,
} from "./data-grid-helpers.ts";
import {
  countEnabledRows,
  materializeDataGridRows,
  validateDataGridRowAuthority,
  type DataGridRowsState,
} from "./data-grid-query.ts";
import { renderDataGridRowCell } from "./data-grid-cell.ts";
import { renderDataGridHeader } from "./data-grid-header-render.ts";
import { dataGridRegionChildren, hasPinnedColumns } from "./data-grid-regions.ts";
import {
  activeDataGridQuery,
  boundedDataGridMaterializedRows,
  dataGridActiveScrollOffset,
  dataGridDescriptorValues,
  dataGridFilterPresentation,
  dataGridLifecycleState,
  dataGridNeedsStacking,
  dataGridRowActionId,
  dataGridRowActionKey,
  dataGridStateFromProps,
  resolveDataGridRenderColumns,
  selectedDataGridRowLabel,
} from "./data-grid-render-helpers.ts";
import type { VirtualizedListSelectionState } from "./virtualized-list-selection.ts";

export { MAX_DATA_GRID_COLUMNS } from "./data-grid-helpers.ts";
export type {
  DataGridCell,
  DataGridCellContext,
  DataGridCellMap,
  DataGridCellRenderer,
  DataGridCellValue,
  DataGridColumn,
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

export {
  DataGridColumnHeader,
  createDataGridColumnModel,
  createDataGridColumnState,
  dataGridColumnIdForAction,
  dataGridColumnRegions,
  dataGridColumnStyle,
  normalizeDataGridColumnState,
  reconcileDataGridColumnState,
  resolveDataGridColumns,
  resizeDataGridColumn,
} from "./data-grid-columns.ts";
export type {
  DataGridColumnDefinition,
  DataGridColumnHeaderProps,
  DataGridColumnLayout,
  DataGridColumnModel,
  DataGridColumnModelOptions,
  DataGridColumnPin,
  DataGridColumnRegions,
  DataGridColumnResizeContext,
  DataGridColumnResizeInput,
  DataGridColumnSizing,
  DataGridColumnState,
  DataGridColumnStateChange,
  DataGridColumnStateInput,
} from "./data-grid-columns.ts";

type WithDataGridColumns<Props> = Props extends unknown
  ? Omit<Props, "columns"> & { readonly columns: readonly DataGridColumnDefinition[] }
  : never;

export type DataGridProps = WithDataGridColumns<DataGridTypesProps> & {
  /** External model for retained uncontrolled or controlled column state. */
  readonly columnModel?: DataGridColumnModel;
  /** Controlled column state; use `initialColumnState` for a one-shot default. */
  readonly columnState?: DataGridColumnState | DataGridColumnStateInput;
  readonly initialColumnState?: DataGridColumnStateInput;
  readonly columnResizeCommandId?: string;
  readonly columnResizeStep?: number;
};

export const DEFAULT_DATA_GRID_MATERIALIZED_ROWS = 16;
export { MAX_DATA_GRID_MATERIALIZED_ROWS } from "./data-grid-render-helpers.ts";

export const DataGrid: CatalogueComponent<DataGridProps> = (props: DataGridProps): UIElement => {
  const ownerId = props.id;
  if (props.viewportColumns !== undefined) return renderDataGrid(props, ownerId);
  const viewportColumns = boundedColumns(undefined);
  const fallback = renderDataGrid({ ...props, viewportColumns }, ownerId);
  return createViewportElement(
    ({ viewport }) => renderDataGrid({ ...props, viewportColumns: viewport.columns }, ownerId),
    undefined,
    fallback.key,
    fallback,
  );
};

function renderDataGrid(props: DataGridProps, ownerId: UIKey | undefined): UIElement {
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
    transformRows: _transformRows,
    state: _state,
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
    columnModel,
    columnState,
    initialColumnState,
    columnResizeCommandId = "data-grid.column.resize",
    columnResizeStep = 1,
    bindings,
    ...rest
  } = props;
  validateDataGridRowAuthority(suppliedRows, source, dataSource, queryResource);
  const columns = sourceColumns.slice(0, MAX_DATA_GRID_COLUMNS);
  const filterSortState = dataGridStateFromProps(props, columns);
  const descriptors = dataGridDescriptorValues(filterSortState);
  const viewportWidth = boundedColumns(viewportColumns);
  const requestedRows = maxMaterializedRows ?? maxVisibleRows ?? maxVisibleItems;
  const materializedRows = boundedDataGridMaterializedRows(requestedRows, columns.length);
  const querySnapshot = queryResource?.snapshot;
  const eagerRows = renderDataGridEagerRows(props, querySnapshot, columns, filterSortState);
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
      selection: dataGridSelectionFromProps(props, filterSortState),
      state: filterSortState,
    }),
  );
  const displayState = renderDataGridDisplayState(querySnapshot, filterSortState, columns);
  const sizingRows = dataGridColumnSizingRows(
    suppliedRows,
    state.visibleSourceRows,
    materializedRows,
  );
  columnModel?.update(columns, sizingRows, columnResizeStep);
  const columnLayouts = resolveDataGridRenderColumns(
    columns,
    sizingRows,
    viewportWidth,
    columnModel,
    columnState,
    initialColumnState,
  );
  const columnRegions = dataGridColumnRegions(columnLayouts, viewportWidth);
  return renderDataGridContent({
    children,
    ownerId,
    columns: columnLayouts,
    columnRegions,
    columnResizeCommandId,
    columnResizeStep,
    emptyLabel,
    filterQuery: displayState.filterQuery,
    querySnapshot,
    label,
    navigation,
    offsetColumn,
    rest,
    rowCommandId,
    sorts: displayState.sorts,
    sortCommandId,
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
    filterState: displayState.state,
    sourceRowCount: suppliedRows?.length ?? source?.count ?? dataSource?.count,
  });
}

interface DataGridContentOptions {
  readonly children: DataGridProps["children"];
  readonly ownerId: UIKey | undefined;
  readonly columns: readonly DataGridColumnLayout[];
  readonly columnRegions: DataGridColumnRegions;
  readonly columnResizeCommandId: string;
  readonly columnResizeStep: number;
  readonly emptyLabel: string;
  readonly filterQuery: string | undefined;
  readonly querySnapshot: DataGridQuerySnapshot | undefined;
  readonly label: string;
  readonly navigation: boolean;
  readonly offsetColumn: number;
  readonly rest: UICommonProps;
  readonly rowCommandId: string;
  readonly sorts: DataGridState["sorts"];
  readonly sortCommandId: string;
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
    ownerId,
    columns,
    columnRegions,
    columnResizeCommandId,
    columnResizeStep,
    emptyLabel,
    filterQuery,
    querySnapshot,
    label,
    navigation,
    offsetColumn,
    rest,
    rowCommandId,
    sortCommandId,
    sorts,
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
  const headerId = suffixedId(ownerId, "header");
  const compact = dataGridNeedsStacking(viewportWidth, columnRegions.visible.length);
  const header = renderDataGridHeader(
    label,
    columns,
    compact,
    headerId,
    sorts,
    sortCommandId,
    surfaceDisabled,
    columnResizeCommandId,
    columnResizeStep,
    columnRegions,
    offsetColumn,
  );
  const filterPresentation = dataGridFilterPresentation(
    filterContent,
    renderFilter,
    filterState,
    filterState.filters.length > 0 ? state.totalCount : (sourceRowCount ?? state.totalCount),
    sourceRowCount ?? state.totalCount,
  );
  const rowChildren = dataGridRows({
    columns,
    columnRegions,
    compact,
    enabledCount,
    label,
    navigation,
    range: state.range,
    rowCommandId,
    rows: state.visibleSourceRows,
    selectedId,
    selection: state.selection,
    selectionControlsRows: state.selectionControlsRows,
    activeIndex: state.activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
    offsetColumn,
    ownerId,
    rowKeys: state.visibleRowKeys,
    renderCell,
  });
  const gridValue = dataGridValue(
    selectedDataGridStateRowLabel(state, selectedId),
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
    columnRegions.visible.length,
    requestedRows !== undefined,
  );
  return renderDataGridSurface({
    children,
    emptyLabel,
    gridValue,
    header,
    headerId,
    label,
    offsetColumn: hasPinnedColumns(columnRegions) ? 0 : offsetColumn,
    rest,
    rowChildren,
    scrollOffset,
    surfaceDisabled,
    filterPresentation,
    visibleStart: state.range.start,
    visibleRows: state.visibleSourceRows.slice(state.range.start, state.range.end),
    visibleRowKeys: state.visibleRowKeys,
    ownerId,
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

interface DataGridRowsOptions {
  readonly columns: readonly DataGridColumnLayout[];
  readonly columnRegions: DataGridColumnRegions;
  readonly compact: boolean;
  readonly enabledCount: number;
  readonly label: string;
  readonly navigation: boolean;
  readonly range: Readonly<{ readonly start: number; readonly end: number }>;
  readonly rowCommandId: string;
  readonly rows: readonly DataGridRow[];
  readonly rowKeys: readonly (UIKey | undefined)[];
  readonly selectedId: UIKey | undefined;
  readonly selection: DataGridRowsState["selection"];
  readonly selectionControlsRows: boolean;
  readonly activeIndex: number;
  readonly routedBindings: DataGridProps["bindings"];
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
  readonly offsetColumn: number;
  readonly ownerId: UIKey | undefined;
  readonly renderCell: DataGridCellRenderer | undefined;
}

function dataGridRows(options: DataGridRowsOptions): readonly UIElement[] {
  const {
    columns,
    columnRegions,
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
    selectionControlsRows,
    activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
    offsetColumn,
    ownerId,
    renderCell,
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const rowKey = rowKeys[index];
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled && dataGridRowSelected(row, selection, selectionControlsRows, selectedId);
    const rowLabel = row.label ?? `row ${String(row.id)}`;
    const visibleColumns = columns.filter((column) => column.visible);
    const rowCellIds = visibleColumns.map((column) =>
      scopedNodeId(
        ownerId,
        "data-grid-cell",
        dataGridCellIdentity(rowKey, index, column.id),
        index,
      ),
    );
    const rowNodeId = scopedNodeId(ownerId, "data-grid-row", rowKey, index);
    const rowCells = visibleColumns.map((column, columnIndex) =>
      renderDataGridRowCell({
        row,
        rowKey,
        column: column.column,
        columnIndex,
        sourceIndex: column.sourceIndex,
        columnCount: visibleColumns.length,
        compact,
        compactWidth: viewportWidth,
        resolvedWidth: column.resolvedWidth,
        selected,
        ids: rowCellIds,
        rowNodeId,
        renderer: renderCell,
        rowIndex: index,
      }),
    );
    const projectedRowCells =
      compact || !hasPinnedColumns(columnRegions)
        ? rowCells
        : dataGridRegionChildren(
            rowCells,
            columns,
            columnRegions,
            rowNodeId,
            rowLabel,
            offsetColumn,
          );
    return scopedView(
      cleanProps({
        label: rowLabel,
        children: projectedRowCells,
        style: mergeInteraction(
          mergeLayout(undefined, {
            direction: compact ? "column" : "row",
            height: cells(compact ? Math.max(1, visibleColumns.length) : 1),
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
            dataGridRowActionId(ownerId, rowKey, index),
            dataGridRowActionKey(ownerId, rowKey, index),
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

function dataGridCellIdentity(
  rowKey: UIKey | undefined,
  rowIndex: number,
  columnId: string,
): string {
  return JSON.stringify([
    rowKey === undefined ? "index" : "key",
    rowKey === undefined ? String(rowIndex) : String(rowKey),
    columnId,
  ]);
}

function dataGridSelectionFromProps(
  props: DataGridProps,
  state: DataGridState,
): VirtualizedListSelectionState | undefined {
  const input = props.state;
  const canonicalState = input !== undefined && "kind" in input && input.kind === "data-grid-state";
  const stateControlsFocus =
    input !== undefined &&
    (canonicalState
      ? state.activeId !== null || state.focusedId !== null
      : "activeId" in input || "activeRowId" in input || "focusedId" in input);
  const stateControlsSelection =
    input !== undefined &&
    (canonicalState
      ? state.selectedId !== null || state.selectedIds.length > 0
      : "selectedId" in input || "selectedIds" in input);
  const controlsFocus =
    stateControlsFocus || props.activeId !== undefined || props.activeRowId !== undefined;
  const controlsSelection = stateControlsSelection || props.selectedId !== undefined;
  if (!controlsFocus && !controlsSelection) return undefined;
  return {
    ...(controlsFocus ? { activeId: state.activeId, focusedId: state.focusedId } : {}),
    ...(controlsSelection ? { selectedId: state.selectedId, selectedIds: state.selectedIds } : {}),
  };
}

function dataGridColumnSizingRows(
  suppliedRows: readonly DataGridRow[] | undefined,
  visibleRows: readonly DataGridRow[],
  materializedRows: number,
): readonly DataGridRow[] {
  return suppliedRows !== undefined && suppliedRows.length <= materializedRows
    ? suppliedRows
    : visibleRows;
}

function renderDataGridEagerRows(
  props: DataGridProps,
  querySnapshot: DataGridQuerySnapshot | undefined,
  columns: readonly DataGridColumnDefinition[],
  state: DataGridState,
): readonly DataGridRow[] | undefined {
  return eagerDataGridRows(props.rows, querySnapshot, columns, state, props.transformRows);
}

function renderDataGridDisplayState(
  querySnapshot: DataGridQuerySnapshot | undefined,
  state: DataGridState,
  columns: readonly DataGridColumnDefinition[],
): ReturnType<typeof dataGridDisplayState> {
  return dataGridDisplayState(activeDataGridQuery(querySnapshot), state, columns);
}

function selectedDataGridStateRowLabel(
  state: DataGridRowsState,
  selectedId: UIKey | undefined,
): string | undefined {
  return selectedDataGridRowLabel(
    state.visibleSourceRows,
    state.selection,
    state.selectionControlsRows,
    selectedId,
  );
}

function dataGridRowSelected(
  row: DataGridRow,
  selection: DataGridRowsState["selection"],
  selectionControlsRows: boolean,
  selectedId: UIKey | undefined,
): boolean {
  if (selection !== undefined && selection.selectedIds.includes(String(row.id))) return true;
  if (selectionControlsRows) return false;
  return selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId);
}
