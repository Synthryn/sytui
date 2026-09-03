import {
  createViewportElement,
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  cells,
  disableBindings,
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
  cellLayout,
  cleanProps,
  collectionActionId,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
  tableCell,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import {
  boundedTableCount,
  compositeWindowRange,
  type CompositeWindowRange,
} from "./composite-window.ts";
import { selectionCell, selectionMarker } from "./selection.ts";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import { boundedCompositeActiveOffset } from "./scroll-area.ts";
import type { CatalogueComponent, TableProps, UIPartStyle } from "./component-types.ts";
import { mergeUIClassName, UI_THEME_GLYPHS } from "./theme.ts";

const MIN_WIDE_COLUMN_WIDTH = 10;
/** Keep a hostile column declaration below the shared mutation budget. */
export const MAX_TABLE_COLUMNS = 128;

const generatedTableOwnerIds = new WeakMap<object, string>();
let nextGeneratedTableOwnerId = 0n;

type TablePartName =
  | "root"
  | "header"
  | "body"
  | "row"
  | "cell"
  | "separator"
  | "empty"
  | "loading";

export type TablePartStyles = Readonly<Partial<Record<TablePartName, UIPartStyle>>>;

type TableRenderProps = TableProps & {
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly partStyles?: TablePartStyles;
};

/** A responsive table; caller bindings follow its single active row. */
export const Table: CatalogueComponent<TableProps> = (props: TableProps): UIElement => {
  const ownerId = tableOwnerId(props);
  const renderProps = props as TableRenderProps;
  if (props.viewportColumns === undefined) {
    const fallback = renderTable(
      { ...renderProps, viewportColumns: boundedColumns(undefined) },
      ownerId,
    );
    return createViewportElement(
      ({ viewport }) => renderTable({ ...renderProps, viewportColumns: viewport.columns }, ownerId),
      undefined,
      fallback.key,
      fallback,
    );
  }
  return renderTable(renderProps, ownerId);
};

function renderTable(props: TableRenderProps, ownerId: UIKey): UIElement {
  const {
    children,
    className: sourceClassName,
    columns,
    rows,
    viewportColumns,
    selectedId,
    maxVisibleItems,
    rowCommandId = "table.select",
    emptyLabel = "no rows",
    loading = false,
    loadingLabel = "loading rows...",
    label = "table",
    navigation = true,
    controller,
    partStyles,
    bindings,
    ...rest
  } = props;
  // A repeated row key would make the row and its cells collide during scene
  // admission. Keep the first occurrence so every action target is unique.
  const uniqueRows = uniqueTableRows(rows);
  const tableColumnsSource = uniqueTableColumns(columns);
  const viewportWidth = boundedColumns(viewportColumns);
  const compact = tableNeedsStacking(viewportWidth, tableColumnsSource.length);
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          uniqueRows.map((row) => row.id),
        );
  const activeIndex = activeTabIndex(uniqueRows, selectedId, selection?.activeIndex);
  const headerId = suffixedId(ownerId, "header");
  const header = tableHeader(label, tableColumnsSource, compact, headerId, partStyles);
  const enabledCount = uniqueRows.reduce(
    (count, row) => count + (row.disabled === true ? 0 : 1),
    0,
  );
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const surfaceDisabled = enabledCount === 0 || rootStyle?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const range = compositeWindowRange(
    uniqueRows.length,
    activeIndex,
    boundedTableCount(maxVisibleItems, tableColumnsSource.length),
  );
  const visibleRows = uniqueRows.slice(range.start, range.end);
  const rowChildren = tableRows({
    activeIndex,
    columns: tableColumnsSource,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows: uniqueRows,
    routedBindings,
    selectedId,
    selection,
    surfaceDisabled,
    viewportWidth,
    ownerId,
    partStyles,
  });
  const visibleSeparators = tableSeparators({
    label,
    ownerId,
    headerId,
    rows: visibleRows,
    rangeStart: range.start,
    partStyles,
  });
  const lifecycle =
    loading && rowChildren.length === 0
      ? [tableState(label, "loading", loadingLabel, ownerId, partStyles)]
      : rowChildren.length === 0
        ? [tableState(label, "empty", emptyLabel, ownerId, partStyles)]
        : [
            ...visibleSeparators,
            ...(loading ? [tableState(label, "loading", loadingLabel, ownerId, partStyles)] : []),
          ];
  const selectedRowLabel = selectedTableRowLabel(uniqueRows, selection, selectedId);
  const scrollOffset = tableActiveScrollOffset(
    uniqueRows.length,
    range.start,
    range.end,
    activeIndex,
    compact,
    tableColumnsSource.length,
    maxVisibleItems !== undefined,
  );
  return renderTableSurface({
    children,
    emptyLabel,
    header,
    headerId,
    label,
    lifecycle,
    loading,
    loadingLabel,
    ownerId,
    partStyles,
    rest,
    rowChildren,
    scrollOffset,
    selectedRowLabel,
    sourceClassName,
    surfaceDisabled,
    visibleRows,
    visibleSeparators,
    rangeStart: range.start,
  });
}

export type { TableProps };

function tableOwnerId(props: TableProps): UIKey {
  if (props.id !== undefined) return props.id;
  const cached = generatedTableOwnerIds.get(props);
  if (cached !== undefined) return cached;
  nextGeneratedTableOwnerId += 1n;
  const generated = `sytui-table-instance-${nextGeneratedTableOwnerId.toString(10)}`;
  generatedTableOwnerIds.set(props, generated);
  return generated;
}

function elementId(element: UIElement): UIKey | undefined {
  const id = element.props.id;
  return typeof id === "string" || typeof id === "number" || typeof id === "bigint"
    ? id
    : undefined;
}

interface TableSurfaceOptions {
  readonly children: TableProps["children"];
  readonly emptyLabel: string;
  readonly header: UIElement;
  readonly headerId: UIKey | undefined;
  readonly label: string;
  readonly lifecycle: readonly UIElement[];
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly ownerId: UIKey;
  readonly partStyles: TablePartStyles | undefined;
  readonly rest: UICommonProps;
  readonly rowChildren: readonly UIElement[];
  readonly scrollOffset: number;
  readonly selectedRowLabel: string | undefined;
  readonly sourceClassName: UICommonProps["className"];
  readonly surfaceDisabled: boolean;
  readonly visibleRows: readonly TableProps["rows"][number][];
  readonly visibleSeparators: readonly UIElement[];
  readonly rangeStart: number;
}

function renderTableSurface(options: TableSurfaceOptions): UIElement {
  const {
    children,
    emptyLabel,
    header,
    headerId,
    label,
    lifecycle,
    loading,
    loadingLabel,
    ownerId,
    partStyles,
    rest,
    rowChildren,
    scrollOffset,
    selectedRowLabel,
    sourceClassName,
    surfaceDisabled,
    visibleRows,
    visibleSeparators,
    rangeStart,
  } = options;
  return NativeScrollArea(
    cleanProps({
      ...rest,
      className: tableClassName(sourceClassName, partStyles),
      label,
      offsetRow: scrollOffset,
      children: [
        header,
        ...(rowChildren.length === 0 ? lifecycle : [...rowChildren, ...lifecycle]),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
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
          [
            ...(headerId === undefined ? [] : [headerId]),
            ...visibleRows
              .map((row, offset) => scopedNodeId(ownerId, "table-row", row.id, rangeStart + offset))
              .filter((id): id is NonNullable<typeof id> => id !== undefined),
            ...visibleSeparators
              .map((separator) => elementId(separator))
              .filter((id): id is NonNullable<typeof id> => id !== undefined),
            ...lifecycle
              .map((state) => elementId(state))
              .filter((id): id is NonNullable<typeof id> => id !== undefined),
          ],
        ),
        "grid",
        label,
      ),
    }),
  );
}

interface TableColumnEntry {
  readonly column: TableProps["columns"][number];
  readonly sourceIndex: number;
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
    unique.push({ column, sourceIndex });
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
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
  readonly ownerId: UIKey | undefined;
  readonly partStyles: TablePartStyles | undefined;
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
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowCellIds = columns.map(({ column }) => cellId(ownerId, row.id, index, column.id));
    const rowNodeId = scopedNodeId(ownerId, "table-row", row.id, index);
    const rowCells = columns.map(({ column, sourceIndex }, columnIndex) =>
      tableRowCell(
        row,
        column,
        columnIndex,
        sourceIndex,
        columns.length,
        compact,
        viewportWidth,
        selected,
        rowCellIds,
        rowNodeId,
        partStyles?.cell,
      ),
    );
    const rowStyle = mergeUIStyle(
      mergeUIStyle(
        mergeLayout(undefined, {
          direction: compact ? "column" : "row",
          height: cells(compact ? Math.max(1, columns.length) : 1),
          overflow: "clip",
        }),
        partStyles?.body?.style,
      ),
      partStyles?.row?.style,
    );
    return scopedView(
      cleanProps({
        label: `row ${String(row.id)}`,
        children: rowCells,
        className: mergeUIClassName(partStyles?.body?.className, partStyles?.row?.className),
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

function tableHeader(
  label: string,
  columns: readonly TableColumnEntry[],
  compact: boolean,
  headerId: UIKey | undefined,
  partStyles: TablePartStyles | undefined,
): UIElement {
  const headerCellIds = columns.map(({ column }) =>
    headerId === undefined ? undefined : suffixedId(headerId, `cell-${column.id}`),
  );
  const headerRelationships = headerCellIds.filter((id): id is UIKey => id !== undefined);
  if (!compact) {
    return NativeView(
      cleanProps({
        ...(headerId === undefined ? {} : { id: headerId }),
        label: `${label} columns`,
        className: partStyles?.header?.className,
        children: columns.map(({ column }, columnIndex) =>
          applyPartStyle(
            Text({
              ...(headerCellIds[columnIndex] === undefined
                ? {}
                : { id: headerCellIds[columnIndex] }),
              text: column.label,
              style: mergeLayout(undefined, cellLayout(columns.length)),
              semantics: withRole(
                withRelationships(undefined, headerId === undefined ? [] : [headerId]),
                "columnheader",
                column.label,
              ),
            }),
            partStyles?.cell,
          ),
        ),
        style: mergeUIStyle(
          mergeLayout(undefined, {
            direction: "row",
            height: cells(1),
            overflow: "clip",
          }),
          partStyles?.header?.style,
        ),
        semantics: withRole(
          withRelationships(undefined, headerRelationships),
          "row",
          `${label} columns`,
        ),
      }),
    );
  }
  const compactHeaderCells = columns.map(({ column }, columnIndex) =>
    applyPartStyle(
      Text({
        ...(headerCellIds[columnIndex] === undefined ? {} : { id: headerCellIds[columnIndex] }),
        text: column.label,
        style: mergeLayout(undefined, cellLayout(1)),
        semantics: withRole(
          withRelationships(undefined, headerId === undefined ? [] : [headerId]),
          "columnheader",
          column.label,
        ),
      }),
      partStyles?.cell,
    ),
  );
  return NativeView(
    cleanProps({
      ...(headerId === undefined ? {} : { id: headerId }),
      label: `${label} records`,
      className: partStyles?.header?.className,
      children:
        compactHeaderCells.length === 0
          ? [applyPartStyle(Text({ text: "no fields", tone: "muted" }), partStyles?.cell)]
          : compactHeaderCells,
      style: mergeUIStyle(
        mergeLayout(undefined, {
          direction: "column",
          height: cells(Math.max(1, columns.length)),
          overflow: "clip",
        }),
        partStyles?.header?.style,
      ),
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
  rowId: TableProps["rows"][number]["id"],
  rowIndex: number,
  columnId: TableProps["columns"][number]["id"],
): UIKey | undefined {
  return scopedNodeId(ownerId, "table-cell", JSON.stringify([String(rowId), columnId]), rowIndex);
}

function tableRowCell(
  row: TableProps["rows"][number],
  column: TableProps["columns"][number],
  columnIndex: number,
  sourceIndex: number,
  columnCount: number,
  compact: boolean,
  compactWidth: number,
  selected: boolean,
  ids: readonly (UIKey | undefined)[],
  rowNodeId: UIKey | undefined,
  cellPartStyle: TablePartStyles["cell"],
): UIElement {
  const text = compact
    ? `${column.label}: ${tableCell(row.cells[sourceIndex])}`
    : tableCell(row.cells[sourceIndex]);
  const style = cellLayout(compact ? 1 : columnCount);
  const id = ids[columnIndex];
  if (selected && columnIndex === 0) {
    const selectedCell = compact
      ? responsiveSelectionCell(
          text,
          column.label,
          style,
          compactWidth,
          id,
          rowNodeId === undefined ? [] : [rowNodeId],
        )
      : selectionCell(text, column.label, style, id, rowNodeId === undefined ? [] : [rowNodeId]);
    return applyPartStyle(selectedCell, cellPartStyle);
  }
  return Text({
    ...(id === undefined ? {} : { id }),
    text,
    label: column.label,
    className: cellPartStyle?.className,
    style: mergeUIStyle(
      mergeLayout(undefined, { ...style, height: cells(1) }),
      cellPartStyle?.style,
    ),
    semantics: withRole(
      withRelationships(undefined, rowNodeId === undefined ? [] : [rowNodeId]),
      "cell",
      column.label,
    ),
  });
}

function responsiveSelectionCell(
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
  compactWidth: number,
  id: UIKey | undefined,
  relationships: readonly UIKey[],
): UIElement {
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: [
        selectionMarker(),
        Text({
          text,
          label,
          style: mergeLayout(undefined, {
            ...style,
            width: { kind: "cells", value: Math.max(1, compactWidth - 1) },
          }),
        }),
      ],
      style: mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
      semantics: withRole(
        withRelationships(undefined, id === undefined ? [] : relationships),
        "cell",
        label,
      ),
    }),
  );
}

function tableClassName(
  sourceClassName: TableProps["className"],
  partStyles: TablePartStyles | undefined,
): TableProps["className"] {
  return mergeUIClassName(sourceClassName, partStyles?.root?.className);
}

interface TableSeparatorOptions {
  readonly label: string;
  readonly ownerId: UIKey;
  readonly headerId: UIKey | undefined;
  readonly rows: readonly TableProps["rows"][number][];
  readonly rangeStart: number;
  readonly partStyles: TablePartStyles | undefined;
}

function tableSeparators(options: TableSeparatorOptions): readonly UIElement[] {
  const { label, ownerId, headerId, rows, rangeStart, partStyles } = options;
  if (rows.length === 0 || partStyles === undefined) return [];
  const separators: UIElement[] = [
    tableSeparator(
      label,
      ownerId,
      "header",
      0,
      headerId,
      scopedNodeId(ownerId, "table-row", rows[0]?.id, rangeStart),
      partStyles,
    ),
  ];
  for (let offset = 1; offset < rows.length; offset += 1) {
    const previous = rows[offset - 1];
    const current = rows[offset];
    if (previous === undefined || current === undefined) continue;
    separators.push(
      tableSeparator(
        label,
        ownerId,
        JSON.stringify([String(previous.id), String(current.id)]),
        rangeStart + offset,
        scopedNodeId(ownerId, "table-row", previous.id, rangeStart + offset - 1),
        scopedNodeId(ownerId, "table-row", current.id, rangeStart + offset),
        partStyles,
      ),
    );
  }
  return separators;
}

function tableSeparator(
  label: string,
  ownerId: UIKey,
  identity: string,
  index: number,
  previousId: UIKey | undefined,
  nextId: UIKey | undefined,
  partStyles: TablePartStyles | undefined,
): UIElement {
  const id = scopedNodeId(ownerId, "table-separator", identity, index);
  const relationships = [previousId, nextId].filter(
    (value): value is NonNullable<typeof value> => value !== undefined,
  );
  return Text({
    ...(id === undefined ? {} : { id }),
    text: UI_THEME_GLYPHS.border.unicode,
    glyph: "border",
    label: `${label} separator`,
    className: partStyles?.separator?.className,
    style: mergeUIStyle(
      mergeLayout(undefined, { width: { kind: "fraction", weight: 1 }, height: cells(1) }),
      partStyles?.separator?.style,
    ),
    semantics: withRole(
      withRelationships({ value: UI_THEME_GLYPHS.border.unicode }, relationships),
      "separator",
      `${label} separator`,
    ),
  });
}

function tableState(
  label: string,
  kind: "empty" | "loading",
  message: string,
  ownerId: UIKey,
  partStyles: TablePartStyles | undefined,
): UIElement {
  const id = suffixedId(ownerId, kind);
  const stateStyle = kind === "loading" ? "loading" : "empty";
  const state = Text({
    ...(id === undefined ? {} : { id }),
    text: message,
    label: `${label} ${stateStyle}`,
    tone: kind === "loading" ? "accent" : "muted",
    semantics: withRole(
      { value: message, live: kind === "loading" ? "polite" : "off" },
      "status",
      `${label} ${stateStyle}`,
    ),
  });
  return applyPartStyle(applyPartStyle(state, partStyles?.body), partStyles?.[kind]);
}

function tableNeedsStacking(viewportColumns: number, columnCount: number): boolean {
  if (responsiveMode(viewportColumns) === "narrow") return true;
  return columnCount > Math.max(1, Math.floor(viewportColumns / MIN_WIDE_COLUMN_WIDTH));
}

function tableActiveScrollOffset(
  totalRows: number,
  start: number,
  end: number,
  activeIndex: number,
  compact: boolean,
  columnCount: number,
  revealWhenAllMaterialized: boolean,
): number {
  const rowHeight = compact ? Math.max(1, columnCount) : 1;
  return boundedCompositeActiveOffset(
    totalRows,
    start,
    end,
    activeIndex,
    rowHeight,
    compact ? Math.max(1, columnCount) : 1,
    revealWhenAllMaterialized,
  );
}

function selectedTableRowLabel(
  rows: TableProps["rows"],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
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
