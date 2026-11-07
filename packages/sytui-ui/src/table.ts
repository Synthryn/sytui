import { createViewportElement, type UIElement, type UIKey } from "@sytui/jsx";
import { disableBindings, mergeUIStyle } from "./component-helpers.ts";
import { activeTabIndex } from "./component-utils.ts";
import { boundedTableCount, compositeWindowRange } from "./composite-window.ts";
import { boundedColumns, DEFAULT_ROWS, suffixedId } from "./catalogue/shell-policy.ts";
import type { CatalogueComponent, TablePartStyles, TableProps } from "./component-types.ts";
import {
  boundedTableOffset,
  fixedCellHeight,
  selectedTableRowLabel,
  tableIsCompact,
} from "./table-structure.ts";
import {
  resolveTableColumns,
  tableStickyRegions,
  tableTrackLength,
  type NormalizedTableProps,
} from "./table-layout.ts";
import {
  matchingTableSelectionSnapshot,
  tableColumnsForViewport,
  tableControllerWindowRange,
} from "./table-controller-view.ts";
import { normalizeTableProps, tableOwnerId } from "./table-model.ts";
import { tableRows } from "./table-interaction.ts";
import { renderTableSurface, tableBodyState, tableHeader } from "./table-rendering.ts";
import {
  boundedStickyColumnCount,
  uniqueTableColumns,
  uniqueTableRows,
} from "./table-validation.ts";

export { MAX_TABLE_COLUMNS } from "./table-validation.ts";

/** A responsive table; caller bindings follow its single active row. */
export const Table: CatalogueComponent<TableProps> = (props: TableProps): UIElement => {
  const ownerId = tableOwnerId(props);
  const localViewportRows = props.viewportRows ?? fixedCellHeight(props.style);
  const fallback = renderTable(
    {
      ...props,
      viewportColumns: props.viewportColumns ?? boundedColumns(undefined),
      viewportRows: props.viewportRows ?? DEFAULT_ROWS,
    },
    ownerId,
    props.viewportRows ?? DEFAULT_ROWS,
    localViewportRows,
  );
  return createViewportElement(
    ({ viewport }) =>
      renderTable(
        {
          ...props,
          viewportColumns: props.viewportColumns ?? viewport.columns,
          viewportRows: props.viewportRows ?? viewport.rows,
        },
        ownerId,
        props.viewportRows ?? viewport.rows,
        localViewportRows,
      ),
    undefined,
    fallback.key,
    fallback,
  );
};

function renderTable(
  props: TableProps,
  ownerId: UIKey,
  viewportRows: number,
  localViewportRows: number | undefined,
): UIElement {
  return renderTableInput(normalizeTableProps(props), ownerId, viewportRows, localViewportRows);
}

function renderTableInput(
  input: NormalizedTableProps,
  ownerId: UIKey,
  viewportRows: number,
  localViewportRows: number | undefined,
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
  const compact = tableIsCompact(viewportWidth, tableColumns.length, stickyRegions.totalWidth);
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
    offsetColumn: boundedTableOffset(input.offsetColumn),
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
    offsetColumn: input.offsetColumn,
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
    viewportRows: localViewportRows ?? viewportRows,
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
    localViewportRows,
  });
}

export type { TablePartStyles, TableProps };
