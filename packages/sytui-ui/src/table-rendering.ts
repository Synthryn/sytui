import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import {
  cells,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { boundedRows, suffixedId } from "./catalogue/shell-policy.ts";
import type { CompositeWindowRange } from "./composite-window.ts";
import type { TablePartStyles, TableProps } from "./component-types.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName, uiThemePaintClassName } from "./theme.ts";
import {
  boundedTableOffset,
  tableActiveScrollOffset,
  tableBody,
  tableSeparators,
  tableState,
} from "./table-structure.ts";
import {
  stickyHeaderChildren,
  tableHeaderCell,
  tableTrackLength,
  type TableColumnEntry,
  type TableStickyRegions,
} from "./table-layout.ts";
import type { TableSelectionSnapshot } from "./table-selection-types.ts";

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

export function tableBodyState(options: TableBodyStateOptions) {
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

export function tableHeader(options: TableHeaderOptions): UIElement {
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
      // Column headings stand apart from the rows under them.
      className: mergeUIClassName("fg-heading bold", partStyles?.header?.className),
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
  readonly localViewportRows: number | undefined;
}

export function renderTableSurface(options: TableSurfaceOptions): UIElement {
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
    localViewportRows,
  } = options;
  const shared = cleanProps({
    ...rest,
    className: tableClassName(sourceClassName, rest.style, partStyles),
    label,
    children: [header, body, ...(children === undefined ? [] : [children])],
    style: mergeInteraction(
      mergeUIStyle(
        mergeLayout(rest.style, {
          direction: "column",
          width: rest.style?.layout?.width ?? fraction(1),
          ...(localViewportRows === undefined
            ? {}
            : { height: cells(boundedRows(localViewportRows)) }),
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

function tableClassName(
  sourceClassName: TableProps["className"],
  sourceStyle: TableProps["style"],
  partStyles: TablePartStyles | undefined,
): TableProps["className"] {
  const rootStyle = mergeUIStyle(sourceStyle, partStyles?.root?.style);
  return mergeUIClassName(
    rootStyle?.recipe === undefined
      ? uiThemePaintClassName("ui-table", { background: false })
      : undefined,
    mergeUIClassName(sourceClassName, partStyles?.root?.className),
  );
}
