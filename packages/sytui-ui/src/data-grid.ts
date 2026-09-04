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
  DataGridProps as DataGridTypesProps,
  DataGridRow,
} from "./data-grid-types.ts";
import {
  DataGridColumnHeader,
  dataGridColumnRegions,
  type DataGridColumnDefinition,
  type DataGridColumnLayout,
  type DataGridColumnModel,
  type DataGridColumnRegions,
  type DataGridColumnState,
  type DataGridColumnStateInput,
} from "./data-grid-columns.ts";
import type { DataGridQuerySnapshot } from "./data-grid-resource.ts";
import type { matchingSelectionSnapshot } from "./controllers.ts";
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
import { cellLayoutForColumn, renderDataGridRowCell } from "./data-grid-cell.ts";
import { dataGridRegionChildren, hasPinnedColumns } from "./data-grid-regions.ts";
import {
  activeDataGridQuery,
  dataGridActiveScrollOffset,
  dataGridDescriptorValues,
  dataGridFilterPresentation,
  dataGridLifecycleState,
  dataGridStateFromProps,
  resolveDataGridRenderColumns,
  selectedDataGridRowLabel,
} from "./data-grid-render-helpers.ts";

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

/** Column layout inputs layered onto the existing DataGrid row contract. */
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

/** Keep the grid header and each materialized row below the scene budget. */
export const MAX_DATA_GRID_MATERIALIZED_ROWS = 512;
export const DEFAULT_DATA_GRID_MATERIALIZED_ROWS = 16;
/** Keep comparison work bounded when a caller supplies an unbounded data set. */
const MIN_WIDE_COLUMN_WIDTH = 10;

function boundedDataGridMaterializedRows(
  requestedRows: number | undefined,
  columnCount: number,
): number {
  return Math.min(MAX_DATA_GRID_MATERIALIZED_ROWS, boundedTableCount(requestedRows, columnCount));
}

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
  const displayState = dataGridDisplayState(query, filterSortState, columns);
  const sizingRows = suppliedRows ?? state.visibleSourceRows;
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
  const headerId = suffixedId(rest.id, "header");
  const compact =
    responsiveMode(viewportWidth) === "narrow" ||
    columnRegions.visible.length > Math.max(1, Math.floor(viewportWidth / MIN_WIDE_COLUMN_WIDTH));
  const header = dataGridHeader(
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
    activeIndex: state.activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
    offsetColumn,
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
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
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
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowLabel = row.label ?? `row ${String(row.id)}`;
    const visibleColumns = columns.filter((column) => column.visible);
    const rowCellIds = visibleColumns.map((_, columnIndex) =>
      scopedNodeId(
        ownerId,
        "data-grid-cell",
        rowKey === undefined
          ? `index-${String(index)}:${String(columnIndex)}`
          : `${String(rowKey)}:${String(columnIndex)}`,
        index,
      ),
    );
    const rowNodeId = scopedNodeId(ownerId, "data-grid-row", rowKey, index);
    const rowCells = visibleColumns.map((column, columnIndex) =>
      renderDataGridRowCell({
        row,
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

function dataGridHeaderCell(
  column: DataGridColumnLayout,
  id: UIKey | undefined,
  layout: ReturnType<typeof cellLayout>,
  compact: boolean,
  headerId: UIKey | undefined,
  sorts: DataGridState["sorts"],
  sortCommandId: string,
  surfaceDisabled: boolean,
  resizeCommandId: string,
  resizeStep: number,
): UIElement {
  const definition = column.column;
  const sortable = definition.sortable !== false && !surfaceDisabled;
  const sort = sorts.find((descriptor) => descriptor.columnId === column.id);
  const sortLabel =
    sort === undefined ? definition.label : `${definition.label} [${sort.direction}]`;
  const semantics = withRole(
    withRelationships(
      {
        ...(sort === undefined ? {} : { value: `sorted ${sort.direction}` }),
        ...(surfaceDisabled ? { state: { disabled: true } } : {}),
      },
      headerId === undefined ? [] : [headerId],
    ),
    "columnheader",
    definition.label,
  );
  if (!compact && column.column.resizable === true) {
    return DataGridColumnHeader({
      ...(id === undefined ? {} : { id }),
      column,
      compact: false,
      disabled: surfaceDisabled,
      focusable: sortable,
      label: definition.label,
      children: Text({ text: sortLabel, label: definition.label }),
      resizeCommandId,
      resizeStep,
      ...(sortable
        ? {
            bindings: actionBindings(
              sortCommandId,
              `sort by ${definition.label}`,
              surfaceDisabled,
              ["Enter", " "],
              collectionActionId(headerId, "data-grid-column", column.id, 0, "sort"),
            ),
          }
        : {}),
      semantics,
    });
  }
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
            `sort by ${definition.label}`,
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
  columns: readonly DataGridColumnLayout[],
  compact: boolean,
  headerId: UIKey | undefined,
  sorts: DataGridState["sorts"],
  sortCommandId: string,
  surfaceDisabled: boolean,
  resizeCommandId: string,
  resizeStep: number,
  regions: DataGridColumnRegions,
  offsetColumn: number,
): UIElement {
  const visibleColumns = columns.filter((column) => column.visible);
  const headerCellIds = visibleColumns.map((_, columnIndex) =>
    headerId === undefined ? undefined : suffixedId(headerId, `cell-${String(columnIndex)}`),
  );
  const headerRelationships = headerCellIds.filter((id): id is UIKey => id !== undefined);
  if (!compact) {
    const headerCells = visibleColumns.map((column, columnIndex) =>
      dataGridHeaderCell(
        column,
        headerCellIds[columnIndex],
        cellLayoutForColumn(column.column, visibleColumns.length, false, column.resolvedWidth),
        false,
        headerId,
        sorts,
        sortCommandId,
        surfaceDisabled,
        resizeCommandId,
        resizeStep,
      ),
    );
    return NativeView(
      cleanProps({
        ...(headerId === undefined ? {} : { id: headerId }),
        label: `${label} columns`,
        children: hasPinnedColumns(regions)
          ? dataGridRegionChildren(headerCells, columns, regions, undefined, label, offsetColumn)
          : headerCells,
        style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
        semantics: withRole(
          withRelationships(undefined, headerRelationships),
          "row",
          `${label} columns`,
        ),
      }),
    );
  }
  const compactHeaderCells = visibleColumns.map((column, columnIndex) =>
    dataGridHeaderCell(
      column,
      headerCellIds[columnIndex],
      cellLayoutForColumn(column.column, 1, true, column.resolvedWidth),
      true,
      headerId,
      sorts,
      sortCommandId,
      surfaceDisabled,
      resizeCommandId,
      resizeStep,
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
        height: cells(Math.max(1, visibleColumns.length)),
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
