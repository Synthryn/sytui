import {
  createViewportElement,
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRole,
  withRelationships,
  withSelection,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  applyPartStyle,
  cleanProps,
  collectionActionId,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import {
  boundedTableCount,
  compositeWindowRange,
  type CompositeWindowRange,
} from "./composite-window.ts";
import {
  boundedColumns,
  boundedRows,
  DEFAULT_ROWS,
  responsiveMode,
  suffixedId,
} from "./catalogue/shell-policy.ts";
import { boundedCompositeActiveOffset } from "./scroll-area.ts";
import type { CatalogueComponent, TablePartStyles, TableProps } from "./component-types.ts";
import { mergeUIClassName } from "./theme.ts";
import { boundedTableOffset, tableBody, tableSeparators, tableState } from "./table-structure.ts";
import {
  resolveTableColumns,
  normalizeTableProps,
  stickyHeaderChildren,
  stickyRowChildren,
  tableHeaderCell,
  tableRowCell,
  tableStickyRegions,
  tableTrackLength,
  type TableColumnEntry,
  type NormalizedTableProps,
  type TableStickyRegions,
} from "./table-layout.ts";
import {
  matchingTableSelectionSnapshot,
  tableColumnsForViewport,
  tableControllerWindowRange,
} from "./table-controller-view.ts";
import type { TableSelectionSnapshot } from "./table-selection-types.ts";

const MIN_WIDE_COLUMN_WIDTH = 10;
/** Keep a hostile column declaration below the shared mutation budget. */
export const MAX_TABLE_COLUMNS = 128;

const generatedTableOwnerIds = new WeakMap<object, string>();
let nextGeneratedTableOwnerId = 0n;

type TableRenderProps = TableProps;

/** A responsive table; caller bindings follow its single active row. */
export const Table: CatalogueComponent<TableProps> = (props: TableProps): UIElement => {
  const ownerId = tableOwnerId(props);
  const fallback = renderTable(
    { ...props, viewportColumns: props.viewportColumns ?? boundedColumns(undefined) },
    ownerId,
    DEFAULT_ROWS,
  );
  return createViewportElement(
    ({ viewport }) =>
      renderTable(
        { ...props, viewportColumns: props.viewportColumns ?? viewport.columns },
        ownerId,
        viewport.rows,
      ),
    undefined,
    fallback.key,
    fallback,
  );
};

function renderTable(props: TableRenderProps, ownerId: UIKey, viewportRows: number): UIElement {
  return renderTableInput(normalizeTableProps(props), ownerId, viewportRows);
}

function renderTableInput(
  input: NormalizedTableProps,
  ownerId: UIKey,
  viewportRows: number,
): UIElement {
  // A repeated row key would make the row and its cells collide during scene
  // admission. Keep the first occurrence so every action target is unique.
  const uniqueRows = uniqueTableRows(input.rows);
  const tableColumnsSource = uniqueTableColumns(input.columns);
  const viewportWidth = boundedColumns(input.viewportColumns);
  const resolvedColumns = resolveTableColumns(tableColumnsSource, uniqueRows, viewportWidth);
  const selection = matchingTableSelectionSnapshot(input.controller, uniqueRows, resolvedColumns);
  const tableColumns = tableColumnsForViewport(resolvedColumns, selection);
  const stickyColumnCount = boundedStickyColumnCount(
    input.requestedStickyColumns ?? input.fixedColumns,
    tableColumns.length,
  );
  const stickyRegions = tableStickyRegions(tableColumns, stickyColumnCount, viewportWidth);
  const compact = tableNeedsStacking(viewportWidth, tableColumns.length, stickyRegions.totalWidth);
  const activeIndex = activeTabIndex(uniqueRows, input.selectedId, selection?.activeIndex);
  const headerId = suffixedId(ownerId, "header");
  const header = tableHeader({
    columns: tableColumns,
    compact,
    headerId,
    label: input.label,
    partStyles: input.partStyles,
    resizeCommandId: input.resizeCommandId,
    resizeStep: input.resizeStep,
    stickyRegions,
    viewportWidth,
    offsetColumn: input.offsetColumn,
    selection,
  });
  const enabledCount = uniqueRows.reduce(
    (count, row) => count + (row.disabled === true ? 0 : 1),
    0,
  );
  const rootStyle = mergeUIStyle(input.rest.style, input.partStyles?.root?.style);
  const surfaceDisabled = enabledCount === 0 || rootStyle?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(input.bindings) : input.bindings;
  const range =
    selection !== undefined && input.maxVisibleItems === undefined
      ? tableControllerWindowRange(selection, uniqueRows.length, tableColumns.length)
      : compositeWindowRange(
          uniqueRows.length,
          activeIndex,
          boundedTableCount(input.maxVisibleItems, tableColumns.length),
        );
  const visibleRows = uniqueRows.slice(range.start, range.end);
  const rowChildren = tableRows({
    activeIndex,
    columns: tableColumns,
    compact,
    enabledCount,
    label: input.label,
    navigation: input.navigation,
    range,
    rowCommandId: input.rowCommandId,
    rows: uniqueRows,
    routedBindings,
    selectedId: input.selectedId,
    selection,
    surfaceDisabled,
    viewportWidth,
    ownerId,
    partStyles: input.partStyles,
    stickyRegions,
    offsetColumn: boundedTableOffset(input.offsetColumn),
  });
  const bodyState = tableBodyState({
    activeIndex,
    columnCount: tableColumns.length,
    compact,
    emptyLabel: input.emptyLabel,
    headerId,
    label: input.label,
    loading: input.loading,
    loadingLabel: input.loadingLabel,
    maxVisibleItems: input.maxVisibleItems !== undefined,
    ownerId,
    partStyles: input.partStyles,
    range,
    rowChildren,
    surfaceDisabled,
    totalRows: uniqueRows.length,
    visibleRows,
    offsetColumn: input.offsetColumn,
    offsetRow:
      input.offsetRow ??
      (selection !== undefined && input.maxVisibleItems === undefined ? 0 : undefined),
    stickyHeader: input.stickyHeader,
    separatorWidth: tableTrackLength(stickyRegions.totalWidth, viewportWidth),
    viewportRows,
  });
  const { body, bodyId, scrollOffset } = bodyState;
  const selectedRowLabel = selectedTableRowLabel(uniqueRows, selection, input.selectedId);
  return renderTableSurface({
    body,
    bodyId,
    children: input.children,
    emptyLabel: input.emptyLabel,
    header,
    headerId,
    label: input.label,
    loading: input.loading,
    loadingLabel: input.loadingLabel,
    partStyles: input.partStyles,
    rest: input.rest,
    rowChildren,
    scrollOffset,
    offsetColumn: input.offsetColumn,
    selectedRowLabel,
    sourceClassName: input.sourceClassName,
    surfaceDisabled,
    stickyHeader: input.stickyHeader,
    stickyRegions,
  });
}

export type { TablePartStyles, TableProps };

interface TableLifecycleOptions {
  readonly emptyLabel: string;
  readonly label: string;
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly ownerId: UIKey;
  readonly partStyles: TablePartStyles | undefined;
  readonly rowCount: number;
}

function tableLifecycle(options: TableLifecycleOptions): readonly UIElement[] {
  const { emptyLabel, label, loading, loadingLabel, ownerId, partStyles, rowCount } = options;
  if (loading) return [tableState(label, "loading", loadingLabel, ownerId, partStyles)];
  if (rowCount === 0) return [tableState(label, "empty", emptyLabel, ownerId, partStyles)];
  return [];
}

interface TableBodyStateOptions {
  readonly activeIndex: number;
  readonly columnCount: number;
  readonly compact: boolean;
  readonly emptyLabel: string;
  readonly headerId: UIKey | undefined;
  readonly label: string;
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly maxVisibleItems: boolean;
  readonly ownerId: UIKey;
  readonly partStyles: TablePartStyles | undefined;
  readonly range: CompositeWindowRange;
  readonly rowChildren: readonly UIElement[];
  readonly surfaceDisabled: boolean;
  readonly totalRows: number;
  readonly visibleRows: readonly TableProps["rows"][number][];
  readonly offsetColumn: number;
  readonly offsetRow: number | undefined;
  readonly stickyHeader: boolean;
  readonly separatorWidth: ReturnType<typeof tableTrackLength>;
  readonly viewportRows: number;
}

function tableBodyState(options: TableBodyStateOptions) {
  const {
    activeIndex,
    columnCount,
    compact,
    emptyLabel,
    headerId,
    label,
    loading,
    loadingLabel,
    maxVisibleItems,
    ownerId,
    partStyles,
    range,
    rowChildren,
    surfaceDisabled,
    totalRows,
    visibleRows,
    offsetColumn,
    offsetRow,
    stickyHeader,
    separatorWidth,
    viewportRows,
  } = options;
  const visibleSeparators = tableSeparators({
    label,
    ownerId,
    headerId,
    rows: visibleRows,
    rangeStart: range.start,
    partStyles,
    width: separatorWidth,
  });
  const lifecycle = tableLifecycle({
    emptyLabel,
    label,
    loading,
    loadingLabel,
    ownerId,
    partStyles,
    rowCount: rowChildren.length,
  });
  const bodyId = suffixedId(ownerId, "body");
  const scrollOffset = tableActiveScrollOffset(
    totalRows,
    range.start,
    range.end,
    activeIndex,
    compact,
    columnCount,
    maxVisibleItems,
    stickyHeader,
    viewportRows,
  );
  const body = tableBody({
    bodyId,
    label,
    lifecycle,
    ownerId,
    partStyles,
    rowChildren,
    rangeStart: range.start,
    surfaceDisabled,
    visibleRows,
    visibleSeparators,
    offsetColumn: boundedTableOffset(offsetColumn),
    offsetRow: boundedTableOffset(offsetRow ?? scrollOffset),
    scrollable: stickyHeader,
  });
  return {
    body,
    bodyId,
    lifecycle,
    scrollOffset: boundedTableOffset(offsetRow ?? scrollOffset),
    visibleSeparators,
  };
}

function tableOwnerId(props: TableProps): UIKey {
  if (props.id !== undefined) return props.id;
  const cached = generatedTableOwnerIds.get(props);
  if (cached !== undefined) return cached;
  nextGeneratedTableOwnerId += 1n;
  const generated = `sytui-table-instance-${nextGeneratedTableOwnerId.toString(10)}`;
  generatedTableOwnerIds.set(props, generated);
  return generated;
}

interface TableSurfaceOptions {
  readonly body: UIElement;
  readonly bodyId: UIKey | undefined;
  readonly children: TableProps["children"];
  readonly emptyLabel: string;
  readonly header: UIElement;
  readonly headerId: UIKey | undefined;
  readonly label: string;
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly partStyles: TablePartStyles | undefined;
  readonly rest: UICommonProps;
  readonly rowChildren: readonly UIElement[];
  readonly scrollOffset: number;
  readonly offsetColumn: number;
  readonly selectedRowLabel: string | undefined;
  readonly sourceClassName: UICommonProps["className"];
  readonly surfaceDisabled: boolean;
  readonly stickyHeader: boolean;
  readonly stickyRegions: TableStickyRegions;
}

function renderTableSurface(options: TableSurfaceOptions): UIElement {
  const {
    body,
    bodyId,
    children,
    emptyLabel,
    header,
    headerId,
    label,
    loading,
    loadingLabel,
    partStyles,
    rest,
    rowChildren,
    scrollOffset,
    offsetColumn,
    selectedRowLabel,
    sourceClassName,
    surfaceDisabled,
    stickyHeader,
    stickyRegions,
  } = options;
  const shared = cleanProps({
    ...rest,
    className: tableClassName(sourceClassName, partStyles),
    label,
    children: [header, body, ...(children === undefined ? [] : [children])],
    style: mergeInteraction(
      mergeUIStyle(
        mergeLayout(rest.style, {
          direction: "column",
          width: rest.style?.layout?.width ?? fraction(1),
          ...(stickyHeader ? { height: fraction(1) } : {}),
          overflow: stickyHeader ? "clip" : "scroll",
        }),
        partStyles?.root?.style,
      ),
      {
        disabled: surfaceDisabled,
        focusable: false,
      },
    ),
    semantics: withRole(
      withRelationships(
        {
          ...rest.semantics,
          value:
            rest.semantics?.value ??
            (loading
              ? loadingLabel
              : (selectedRowLabel ?? (rowChildren.length === 0 ? emptyLabel : label))),
        },
        [...(headerId === undefined ? [] : [headerId]), ...(bodyId === undefined ? [] : [bodyId])],
      ),
      "grid",
      label,
    ),
  });
  if (!stickyHeader && stickyRegions.left.length === 0 && stickyRegions.right.length === 0) {
    return NativeScrollArea(
      cleanProps({
        ...shared,
        offsetColumn: boundedTableOffset(offsetColumn),
        offsetRow: scrollOffset,
      }),
    );
  }
  if (!stickyHeader) {
    return NativeScrollArea(
      cleanProps({
        ...shared,
        children: [header, body, ...(children === undefined ? [] : [children])],
        offsetColumn: 0,
        offsetRow: scrollOffset,
      }),
    );
  }
  const headerViewport =
    stickyRegions.left.length === 0 && stickyRegions.right.length === 0
      ? horizontalTableViewport(header, offsetColumn, "header")
      : header;
  return NativeView(
    cleanProps({
      ...shared,
      children: [headerViewport, body, ...(children === undefined ? [] : [children])],
    }),
  );
}

function horizontalTableViewport(
  element: UIElement,
  offsetColumn: number,
  label: string,
): UIElement {
  return NativeScrollArea(
    cleanProps({
      children: element,
      label: `${label} viewport`,
      offsetColumn: boundedTableOffset(offsetColumn),
      style: mergeLayout(undefined, { direction: "row", overflow: "scroll" }),
    }),
  );
}

function uniqueTableColumns(columns: TableProps["columns"]): readonly TableColumnEntry[] {
  const seen = new Set<string>();
  const unique: TableColumnEntry[] = [];
  const limit = Math.min(columns.length, MAX_TABLE_COLUMNS);
  for (let sourceIndex = 0; sourceIndex < limit; sourceIndex += 1) {
    const column = columns[sourceIndex];
    if (column === undefined) continue;
    const key = column.id;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      column,
      sourceIndex,
      layout: {
        id: key,
        index: unique.length,
        align: "left",
        flex: 1,
        resolvedWidth: 1,
        sizing: "flex",
        sticky: null,
        width: undefined,
      },
    });
  }
  return unique;
}

function uniqueTableRows(rows: TableProps["rows"]): TableProps["rows"] {
  const seen = new Set<string>();
  const unique: TableProps["rows"][number][] = [];
  for (const row of rows) {
    const key = String(row.id);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

interface TableRowsOptions {
  readonly activeIndex: number;
  readonly columns: readonly TableColumnEntry[];
  readonly compact: boolean;
  readonly enabledCount: number;
  readonly label: string;
  readonly navigation: boolean;
  readonly range: CompositeWindowRange;
  readonly rowCommandId: string;
  readonly rows: TableProps["rows"];
  readonly routedBindings: TableProps["bindings"];
  readonly selectedId: TableProps["selectedId"];
  readonly selection: TableSelectionSnapshot | undefined;
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
  readonly ownerId: UIKey | undefined;
  readonly partStyles: TablePartStyles | undefined;
  readonly stickyRegions: TableStickyRegions;
  readonly offsetColumn: number;
}

function tableRows(options: TableRowsOptions): readonly UIElement[] {
  const {
    activeIndex,
    columns,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows,
    routedBindings,
    selectedId,
    selection,
    surfaceDisabled,
    viewportWidth,
    ownerId,
    partStyles,
    stickyRegions,
    offsetColumn,
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection === undefined
        ? selectedId === undefined
          ? row.selected === true
          : sameKey(row.id, selectedId)
        : (selection.cursorType === "row" || selection.cursorType === "cell") &&
          selection.selectedIndices.includes(index));
    const rowCellIds = columns.map(({ column }) => cellId(ownerId, row.id, index, column.id));
    const rowNodeId = scopedNodeId(ownerId, "table-row", row.id, index);
    const rowCells = columns.map((entry, columnIndex) =>
      tableRowCell(
        row,
        entry,
        columnIndex,
        compact,
        viewportWidth,
        selected,
        rowCellIds,
        rowNodeId,
        partStyles?.cell,
        selection,
        index,
        disabled,
      ),
    );
    const rowStyle = mergeUIStyle(
      mergeLayout(undefined, {
        direction: compact ? "column" : "row",
        height: cells(compact ? Math.max(1, columns.length) : 1),
        overflow: "clip",
        ...(compact ? {} : { width: tableTrackLength(stickyRegions.totalWidth, viewportWidth) }),
      }),
      partStyles?.row?.style,
    );
    const rowContent =
      compact || (stickyRegions.left.length === 0 && stickyRegions.right.length === 0)
        ? rowCells
        : stickyRowChildren(rowCells, columns, stickyRegions, rowNodeId, label, offsetColumn);
    return scopedView(
      cleanProps({
        label: `row ${String(row.id)}`,
        children: rowContent,
        className: partStyles?.row?.className,
        style: mergeInteraction(rowStyle, {
          disabled,
          focusable: !disabled && index === activeIndex,
        }),
        semantics: withRole(
          withRelationships(
            withSelection({}, selected, disabled),
            rowCellIds.filter((id): id is NonNullable<typeof id> => id !== undefined),
          ),
          "row",
          `row ${String(row.id)}`,
        ),
        bindings: [
          ...(index === activeIndex && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            row.commandId ?? rowCommandId,
            `select row ${String(row.id)}`,
            disabled,
            ["Enter", " "],
            collectionActionId(ownerId, "table-row", row.id, index),
          ),
          ...(navigation && enabledCount > 0 && index === activeIndex
            ? selectionNavigationBindings(label, disabled)
            : []),
        ],
      }),
      ownerId,
      "table-row",
      row.id,
      index,
    );
  });
}

interface TableHeaderOptions {
  readonly columns: readonly TableColumnEntry[];
  readonly compact: boolean;
  readonly headerId: UIKey | undefined;
  readonly label: string;
  readonly partStyles: TablePartStyles | undefined;
  readonly resizeCommandId: string;
  readonly resizeStep: number;
  readonly stickyRegions: TableStickyRegions;
  readonly viewportWidth: number;
  readonly offsetColumn: number;
  readonly selection: TableSelectionSnapshot | undefined;
}

function tableHeader(options: TableHeaderOptions): UIElement {
  const {
    columns,
    compact,
    headerId,
    label,
    partStyles,
    resizeCommandId,
    resizeStep,
    stickyRegions,
    viewportWidth,
    offsetColumn,
    selection,
  } = options;
  const headerCellIds = columns.map(({ column }) =>
    headerId === undefined ? undefined : suffixedId(headerId, `cell-${column.id}`),
  );
  const headerRelationships = headerCellIds.filter((id): id is UIKey => id !== undefined);
  const compactHeader = compact
    ? columns.map((entry, columnIndex) =>
        tableHeaderCell({
          compact,
          entry,
          headerId,
          headerCellId: headerCellIds[columnIndex],
          columnIndex,
          label,
          partStyles,
          resizeCommandId,
          resizeStep,
          selection,
        }),
      )
    : [];
  const headerChildren = compact
    ? compactHeader.length === 0
      ? [applyPartStyle(Text({ text: "no fields", tone: "muted" }), partStyles?.cell)]
      : compactHeader
    : columns.map((entry, columnIndex) =>
        tableHeaderCell({
          compact,
          entry,
          headerId,
          headerCellId: headerCellIds[columnIndex],
          columnIndex,
          label,
          partStyles,
          resizeCommandId,
          resizeStep,
          selection,
        }),
      );
  const header = NativeView(
    cleanProps({
      ...(headerId === undefined ? {} : { id: headerId }),
      label: `${label} ${compact ? "records" : "columns"}`,
      className: partStyles?.header?.className,
      children:
        compact || (stickyRegions.left.length === 0 && stickyRegions.right.length === 0)
          ? headerChildren
          : stickyHeaderChildren(
              headerChildren,
              columns,
              stickyRegions,
              headerId,
              label,
              offsetColumn,
            ),
      style: mergeUIStyle(
        mergeLayout(undefined, {
          direction: compact ? "column" : "row",
          height: cells(Math.max(1, compact ? columns.length : 1)),
          overflow: "clip",
          ...(compact ? {} : { width: tableTrackLength(stickyRegions.totalWidth, viewportWidth) }),
        }),
        partStyles?.header?.style,
      ),
      semantics: withRole(
        withRelationships(undefined, headerRelationships),
        "row",
        `${label} ${compact ? "records" : "columns"}`,
      ),
    }),
  );
  return header;
}

function cellId(
  ownerId: UIKey | undefined,
  rowId: TableProps["rows"][number]["id"],
  rowIndex: number,
  columnId: TableProps["columns"][number]["id"],
): UIKey | undefined {
  return scopedNodeId(ownerId, "table-cell", JSON.stringify([String(rowId), columnId]), rowIndex);
}

function tableClassName(
  sourceClassName: TableProps["className"],
  partStyles: TablePartStyles | undefined,
): TableProps["className"] {
  return mergeUIClassName(sourceClassName, partStyles?.root?.className);
}

function tableNeedsStacking(
  viewportColumns: number,
  columnCount: number,
  totalWidth = viewportColumns,
): boolean {
  if (responsiveMode(viewportColumns) === "narrow" && totalWidth <= viewportColumns) return true;
  return columnCount > Math.max(1, Math.floor(viewportColumns / MIN_WIDE_COLUMN_WIDTH));
}

function boundedStickyColumnCount(value: number | undefined, columnCount: number): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(columnCount, Math.max(0, Math.floor(value)));
}

function tableActiveScrollOffset(
  totalRows: number,
  start: number,
  end: number,
  activeIndex: number,
  compact: boolean,
  columnCount: number,
  revealWhenAllMaterialized: boolean,
  stickyHeader = false,
  viewportRows = DEFAULT_ROWS,
): number {
  const rowHeight = compact ? Math.max(1, columnCount) : 1;
  const leadingRows = stickyHeader ? 0 : compact ? Math.max(1, columnCount) : 1;
  const activeTop = boundedCompositeActiveOffset(
    totalRows,
    start,
    end,
    activeIndex,
    rowHeight,
    leadingRows,
    true,
  );
  if (revealWhenAllMaterialized || start !== 0 || end !== totalRows) return activeTop;
  if (activeTop + rowHeight <= boundedRows(viewportRows)) return 0;
  return Math.max(0, activeTop + rowHeight - boundedRows(viewportRows));
}

function selectedTableRowLabel(
  rows: TableProps["rows"],
  selection: TableSelectionSnapshot | undefined,
  selectedId: TableProps["selectedId"],
): string | undefined {
  const index =
    selection?.activeIndex ??
    (selectedId === undefined ? rows.findIndex((row) => row.selected === true) : -1);
  if (index >= 0) {
    const row = rows[index];
    if (row !== undefined && row.disabled !== true) return String(row.id);
  }
  if (selectedId !== undefined) {
    const row = rows.find((candidate) => sameKey(candidate.id, selectedId));
    return row?.disabled === true ? undefined : row === undefined ? undefined : String(row.id);
  }
  return undefined;
}
