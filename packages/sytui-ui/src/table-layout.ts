import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { graphemeMetrics } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import {
  cells,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { applyPartStyle, cellLayout, cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import { dataGridCellText } from "./data-grid-helpers.ts";
import { selectionCell, selectionMarker } from "./selection.ts";
import { UI_THEME_GLYPHS } from "./theme.ts";
import type {
  TableCell,
  TableColumn,
  TablePartStyles,
  TableProps,
  TableRichCell,
} from "./component-types.ts";
import { boundedTableOffset, elementId } from "./table-structure.ts";

export interface TableColumnEntry {
  readonly column: TableColumn;
  readonly sourceIndex: number;
  readonly layout: TableColumnLayout;
}

export interface NormalizedTableProps {
  readonly children: TableProps["children"];
  readonly sourceClassName: TableProps["className"];
  readonly columns: TableProps["columns"];
  readonly rows: TableProps["rows"];
  readonly viewportColumns: TableProps["viewportColumns"];
  readonly offsetColumn: number;
  readonly offsetRow: TableProps["offsetRow"];
  readonly stickyHeader: boolean;
  readonly requestedStickyColumns: TableProps["stickyColumns"];
  readonly fixedColumns: TableProps["fixedColumns"];
  readonly resizeCommandId: string;
  readonly resizeStep: number;
  readonly selectedId: TableProps["selectedId"];
  readonly maxVisibleItems: TableProps["maxVisibleItems"];
  readonly rowCommandId: string;
  readonly emptyLabel: string;
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly label: string;
  readonly navigation: boolean;
  readonly controller: TableProps["controller"];
  readonly partStyles: TablePartStyles | undefined;
  readonly bindings: TableProps["bindings"];
  readonly rest: UICommonProps;
}

export function normalizeTableProps(props: TableProps): NormalizedTableProps {
  const {
    children,
    className: sourceClassName,
    columns,
    rows,
    viewportColumns,
    offsetColumn = 0,
    offsetRow,
    stickyHeader = false,
    stickyColumns: requestedStickyColumns,
    fixedColumns,
    resizeCommandId = "table.resize",
    resizeStep = 1,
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
  return {
    children,
    sourceClassName,
    columns,
    rows,
    viewportColumns,
    offsetColumn,
    offsetRow,
    stickyHeader,
    requestedStickyColumns,
    fixedColumns,
    resizeCommandId,
    resizeStep,
    selectedId,
    maxVisibleItems,
    rowCommandId,
    emptyLabel,
    loading,
    loadingLabel,
    label,
    navigation,
    controller,
    partStyles,
    bindings,
    rest,
  };
}

export type TableColumnSizing = "fixed" | "flex" | "content";

export interface TableColumnLayout {
  readonly id: string;
  readonly index: number;
  readonly sizing: TableColumnSizing;
  /** Resolved cell width for fixed/content tracks; flexible tracks are undefined. */
  readonly width: number | undefined;
  /** Deterministic physical width used by sticky region shells. */
  readonly resolvedWidth: number;
  /** Positive relative weight for flexible tracks. */
  readonly flex: number;
  readonly align: "left" | "center" | "right";
  readonly sticky: "left" | "right" | null;
}

export interface TableStickyRegions {
  readonly left: readonly number[];
  readonly right: readonly number[];
  readonly scroll: readonly number[];
  readonly totalWidth: number;
  readonly viewportWidth: number;
  readonly leftWidth: number;
  readonly rightWidth: number;
}

function alignmentSpacer(): UIElement {
  return Text({ text: "", className: "grow" });
}

const MAX_TABLE_COLUMN_WIDTH = 32_768;
const MAX_TABLE_CONTENT_ROWS = 16_384;

export function resolveTableColumns(
  columns: readonly TableColumnEntry[],
  rows: readonly TableProps["rows"][number][],
  viewportWidth: number,
): readonly TableColumnEntry[] {
  const provisional = columns.map((entry, index) => {
    const column = entry.column;
    const width = columnWidth(column, rows, entry.sourceIndex);
    const sizing = width.kind;
    const flex = boundedColumnFlex(column.flex);
    const sticky =
      column.sticky === true || column.sticky === "left"
        ? "left"
        : column.sticky === "right"
          ? "right"
          : null;
    const layout: TableColumnLayout = {
      id: column.id,
      index,
      sizing,
      width: width.value,
      resolvedWidth: 1,
      flex,
      align: column.align ?? "left",
      sticky,
    };
    return { ...entry, layout };
  });
  const widths = tableResolvedWidths(provisional, viewportWidth);
  return provisional.map((entry, index) => ({
    ...entry,
    layout: { ...entry.layout, resolvedWidth: widths[index] ?? 1 },
  }));
}

function columnWidth(
  column: TableColumn,
  rows: readonly TableProps["rows"][number][],
  sourceIndex: number,
): { readonly kind: TableColumnSizing; readonly value: number | undefined } {
  if (typeof column.width === "number") {
    return { kind: "fixed", value: boundedColumnWidth(column.width, column) };
  }
  if (column.width === "content" || column.width === "auto") {
    return { kind: "content", value: contentColumnWidth(column, rows, sourceIndex) };
  }
  return { kind: "flex", value: undefined };
}

function contentColumnWidth(
  column: TableColumn,
  rows: readonly TableProps["rows"][number][],
  sourceIndex: number,
): number {
  let width = boundedTextWidth(column.label);
  const limit = Math.min(rows.length, MAX_TABLE_CONTENT_ROWS);
  for (let index = 0; index < limit; index += 1) {
    const row = rows[index];
    if (row === undefined) continue;
    width = Math.max(width, boundedTextWidth(tableCellText(row.cells[sourceIndex])));
  }
  return boundedColumnWidth(width, column);
}

function boundedColumnWidth(value: number, column: TableColumn): number {
  const minimum = boundedInteger(column.minWidth, 1);
  const maximum = Math.max(minimum, boundedInteger(column.maxWidth, MAX_TABLE_COLUMN_WIDTH));
  return Math.min(maximum, Math.max(minimum, boundedInteger(value, minimum)));
}

function boundedColumnFlex(value: number | undefined): number {
  return boundedInteger(value, 1);
}

function boundedInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_TABLE_COLUMN_WIDTH, Math.max(1, Math.floor(value)));
}

function boundedTextWidth(value: string): number {
  const metrics = graphemeMetrics(value);
  const width = metrics.widths.reduce((sum, clusterWidth) => sum + clusterWidth, 0);
  return Math.min(MAX_TABLE_COLUMN_WIDTH, Math.max(1, width));
}

export function tableTrackLength(
  totalWidth: number,
  viewportWidth: number,
): ReturnType<typeof cells> | ReturnType<typeof fraction> {
  return totalWidth > viewportWidth ? cells(totalWidth) : fraction(1);
}

function tableResolvedWidths(
  columns: readonly TableColumnEntry[],
  viewportWidth: number,
): readonly number[] {
  const fixed = columns.reduce((sum, entry) => sum + (entry.layout.width ?? 0), 0);
  const remainder = Math.max(0, viewportWidth - fixed);
  const flexible = columns
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.layout.width === undefined);
  if (flexible.length === 0) return columns.map((entry) => entry.layout.width ?? 0);
  const totalWeight = flexible.reduce((sum, { entry }) => sum + entry.layout.flex, 0);
  const allocations = new Map<number, number>();
  let allocated = 0;
  const ranked = flexible.map(({ entry, index }) => {
    const exact = (remainder * entry.layout.flex) / totalWeight;
    const whole = Math.floor(exact);
    allocations.set(index, whole);
    allocated += whole;
    return { fraction: exact - whole, index };
  });
  ranked.sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (let index = 0; index < remainder - allocated; index += 1) {
    const target = ranked[index % ranked.length];
    if (target !== undefined)
      allocations.set(target.index, (allocations.get(target.index) ?? 0) + 1);
  }
  return columns.map((entry, index) => entry.layout.width ?? allocations.get(index) ?? 0);
}

export function tableStickyRegions(
  columns: readonly TableColumnEntry[],
  stickyColumnCount: number,
  viewportWidth: number,
): TableStickyRegions {
  const left: number[] = [];
  const right: number[] = [];
  const scroll: number[] = [];
  for (const entry of columns) {
    const index = entry.layout.index;
    if (index < stickyColumnCount || entry.layout.sticky === "left") left.push(index);
    else if (entry.layout.sticky === "right") right.push(index);
    else scroll.push(index);
  }
  const widths = tableResolvedWidths(columns, viewportWidth);
  return Object.freeze({
    left: Object.freeze(left),
    right: Object.freeze(right),
    scroll: Object.freeze(scroll),
    totalWidth: widths.reduce((sum, width) => sum + width, 0),
    viewportWidth,
    leftWidth: tableRegionWidth(columns, left),
    rightWidth: tableRegionWidth(columns, right),
  });
}

export interface TableHeaderCellOptions {
  readonly compact: boolean;
  readonly entry: TableColumnEntry;
  readonly headerId: UIKey | undefined;
  readonly headerCellId: UIKey | undefined;
  readonly label: string;
  readonly partStyles: TablePartStyles | undefined;
  readonly resizeCommandId: string;
  readonly resizeStep: number;
}

export function tableHeaderCell(options: TableHeaderCellOptions): UIElement {
  const { compact, entry, headerId, headerCellId, label, partStyles, resizeCommandId, resizeStep } =
    options;
  const { column, layout } = entry;
  const style = tableColumnStyle(entry, compact);
  const resizable = !compact && column.resizable === true;
  const wrapped = resizable || layout.align !== "left";
  const text = Text({
    ...(!wrapped && headerCellId !== undefined ? { id: headerCellId } : {}),
    text: column.label,
    label: column.label,
    ...(resizable && layout.width === undefined ? { className: "grow" } : {}),
    style: mergeLayout(undefined, {
      ...(resizable ? resizeHeaderContentStyle(entry) : style),
      height: cells(1),
    }),
    ...(wrapped
      ? {}
      : {
          semantics: withRole(
            withRelationships(undefined, headerId === undefined ? [] : [headerId]),
            "columnheader" as const,
            column.label,
          ),
        }),
  });
  const handle = resizable
    ? tableResizeHandle({
        column,
        headerCellId,
        label,
        resizeCommandId,
        resizeStep,
      })
    : undefined;
  const aligned =
    layout.align === "left" && handle === undefined ? text : alignedTableText(text, layout.align);
  if (!wrapped) return applyPartStyle(text, partStyles?.cell);
  const content = handle === undefined ? [aligned] : [aligned, handle];
  return applyPartStyle(
    NativeView(
      cleanProps({
        ...(headerCellId === undefined ? {} : { id: headerCellId }),
        children: content,
        style: mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
        semantics: withRole(
          withRelationships(undefined, headerId === undefined ? [] : [headerId]),
          "columnheader",
          column.label,
        ),
      }),
    ),
    partStyles?.cell,
  );
}

function resizeHeaderContentStyle(entry: TableColumnEntry): ReturnType<typeof cellLayout> {
  if (entry.layout.width === undefined) return { overflow: "clip" };
  return { width: cells(Math.max(1, entry.layout.width - 1)), overflow: "clip" };
}
export function tableRowCell(
  row: TableProps["rows"][number],
  entry: TableColumnEntry,
  columnIndex: number,
  compact: boolean,
  compactWidth: number,
  selected: boolean,
  ids: readonly (UIKey | undefined)[],
  rowNodeId: UIKey | undefined,
  cellPartStyle: TablePartStyles["cell"],
): UIElement {
  const { column, sourceIndex, layout } = entry;
  const cellLabel = tableCellLabel(row.cells[sourceIndex], column.label);
  const text = compact
    ? `${column.label}: ${tableCellText(row.cells[sourceIndex])}`
    : tableCellText(row.cells[sourceIndex]);
  const style = tableColumnStyle(entry, compact);
  const id = ids[columnIndex];
  const value = row.cells[sourceIndex];
  if (selected && columnIndex === 0) {
    const selectedCell =
      layout.align === "left" && !isRichTableCell(value)
        ? compact
          ? responsiveSelectionCell(
              text,
              cellLabel,
              style,
              compactWidth,
              id,
              rowNodeId === undefined ? [] : [rowNodeId],
            )
          : selectionCell(text, cellLabel, style, id, rowNodeId === undefined ? [] : [rowNodeId])
        : tableSelectionCell(
            tableCellChild(value, text),
            isRichTableCell(value) ? tableCellText(value) : text,
            cellLabel,
            style,
            compact ? compactWidth : layout.resolvedWidth,
            id,
            rowNodeId === undefined ? [] : [rowNodeId],
            layout.align,
          );
    return applyPartStyle(selectedCell, cellPartStyle);
  }
  const cell = tableCellChild(value, text);
  if (layout.align === "left" && !isRichTableCell(value)) {
    return Text({
      ...(id === undefined ? {} : { id }),
      text,
      label: cellLabel,
      className: cellPartStyle?.className,
      style: mergeUIStyle(
        mergeLayout(undefined, { ...style, height: cells(1) }),
        cellPartStyle?.style,
      ),
      semantics: withRole(
        withRelationships(undefined, rowNodeId === undefined ? [] : [rowNodeId]),
        "cell",
        cellLabel,
      ),
    });
  }
  return applyPartStyle(
    NativeView(
      cleanProps({
        ...(id === undefined ? {} : { id }),
        children: [alignedTableChild(cell, layout.align)],
        label: cellLabel,
        style: mergeUIStyle(
          mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
          cellPartStyle?.style,
        ),
        semantics: withRole(
          withRelationships(undefined, rowNodeId === undefined ? [] : [rowNodeId]),
          "cell",
          cellLabel,
        ),
      }),
    ),
    cellPartStyle,
  );
}

export function tableColumnStyle(
  entry: TableColumnEntry,
  compact: boolean,
): ReturnType<typeof cellLayout> {
  if (compact) return cellLayout(1);
  if (entry.layout.width !== undefined) {
    return { width: cells(entry.layout.width), overflow: "clip" };
  }
  return { width: fraction(entry.layout.flex), overflow: "clip" };
}

export function tableCellText(value: TableCell): string {
  return dataGridCellText(value);
}

function tableCellLabel(value: TableCell, fallback: string): string {
  return isTableRichCell(value) && value.label !== undefined ? value.label : fallback;
}

export function isRichTableCell(value: TableCell): boolean {
  return (
    (typeof value === "object" && value !== null && !Array.isArray(value) && "kind" in value) ||
    Array.isArray(value) ||
    isTableRichCell(value)
  );
}

function isTableRichCell(value: TableCell): value is TableRichCell {
  if (typeof value !== "object" || value === null || Array.isArray(value) || "kind" in value) {
    return false;
  }
  return (
    "content" in value ||
    "text" in value ||
    "value" in value ||
    "sortValue" in value ||
    "label" in value ||
    "className" in value ||
    "style" in value ||
    "tone" in value
  );
}

export function tableCellChild(value: TableCell, fallback: string): UIChild {
  if (!isRichTableCell(value)) return fallback;
  if (isTableRichCell(value)) {
    const content = value.content;
    if (content !== undefined) return content;
    const explicit = value.text ?? value.value;
    const text = explicit === undefined || explicit === null ? fallback : String(explicit);
    return text;
  }
  return value;
}

function alignedTableText(text: UIElement, align: "left" | "center" | "right"): UIElement {
  if (align === "left") return text;
  return alignedTableChild(text, align);
}

function alignedTableChild(child: UIChild, align: "left" | "center" | "right"): UIElement {
  const children =
    align === "right"
      ? [alignmentSpacer(), child]
      : align === "center"
        ? [alignmentSpacer(), child, alignmentSpacer()]
        : [child, alignmentSpacer()];
  return NativeView(
    cleanProps({
      children,
      style: mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
    }),
  );
}

function tableSelectionCell(
  content: UIChild,
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
  compactWidth: number | undefined,
  id: UIKey | undefined,
  relationships: readonly UIKey[],
  align: "left" | "center" | "right",
): UIElement {
  const contentWidth = compactWidth === undefined ? undefined : Math.max(1, compactWidth - 1);
  const selectedContent =
    contentWidth === undefined
      ? content
      : isRichTableCell(content)
        ? NativeView(
            cleanProps({
              children: content,
              style: { layout: { direction: "row", width: cells(contentWidth), overflow: "clip" } },
            }),
          )
        : Text({ text, label, style: { layout: { width: cells(contentWidth) } } });
  const alignedContent =
    align === "left" ? selectedContent : alignedTableChild(selectedContent, align);
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: [selectionMarker(), alignedContent],
      style: mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
      semantics: withRole(withRelationships(undefined, relationships), "cell", label),
    }),
  );
}

export function stickyRowChildren(
  cellsForRow: readonly UIElement[],
  columns: readonly TableColumnEntry[],
  regions: TableStickyRegions,
  rowId: UIKey | undefined,
  label: string,
  offsetColumn: number,
): readonly UIElement[] {
  const parts: UIElement[] = [];
  if (regions.left.length > 0) {
    parts.push(
      stickyTableRegion(
        "left",
        cellsForRow,
        columns,
        regions.left,
        rowId,
        label,
        undefined,
        regions,
      ),
    );
  }
  if (regions.scroll.length > 0) {
    parts.push(
      stickyTableRegion(
        "scroll",
        cellsForRow,
        columns,
        regions.scroll,
        rowId,
        label,
        offsetColumn,
        regions,
      ),
    );
  }
  if (regions.right.length > 0) {
    parts.push(
      stickyTableRegion(
        "right",
        cellsForRow,
        columns,
        regions.right,
        rowId,
        label,
        undefined,
        regions,
      ),
    );
  }
  return parts;
}

function stickyTableRegion(
  side: "left" | "scroll" | "right",
  cellsForRow: readonly UIElement[],
  columns: readonly TableColumnEntry[],
  indexes: readonly number[],
  rowId: UIKey | undefined,
  label: string,
  offsetColumn: number | undefined,
  regions: TableStickyRegions,
): UIElement {
  const children = indexes
    .map((index) => cellsForRow[index])
    .filter((cell): cell is UIElement => cell !== undefined);
  const width = indexes.reduce((sum, index) => sum + tableColumnResolvedWidth(columns[index]), 0);
  const regionId = rowId === undefined ? undefined : suffixedId(rowId, `sticky-${side}`);
  const viewportWidth =
    side === "scroll"
      ? Math.max(1, regions.viewportWidth - regions.leftWidth - regions.rightWidth)
      : width;
  const region = NativeView(
    cleanProps({
      ...(regionId === undefined ? {} : { id: regionId }),
      children,
      label: `${label} ${side} columns`,
      style: mergeLayout(undefined, {
        direction: "row",
        width: cells(Math.max(1, width)),
        height: cells(1),
        overflow: "clip",
      }),
      semantics: withRole(
        withRelationships(
          undefined,
          children
            .map((child) => elementId(child))
            .filter((id): id is NonNullable<typeof id> => id !== undefined),
        ),
        "region",
        `${label} ${side} columns`,
      ),
    }),
  );
  if (offsetColumn === undefined) return region;
  return NativeScrollArea(
    cleanProps({
      children: region,
      label: `${label} ${side} columns viewport`,
      offsetColumn: boundedTableOffset(offsetColumn),
      style: mergeLayout(undefined, {
        direction: "row",
        width: cells(viewportWidth),
        height: cells(1),
        overflow: "scroll",
      }),
    }),
  );
}

export function stickyHeaderChildren(
  headerCells: readonly UIElement[],
  columns: readonly TableColumnEntry[],
  regions: TableStickyRegions,
  headerId: UIKey | undefined,
  label: string,
  offsetColumn: number,
): readonly UIElement[] {
  const parts: UIElement[] = [];
  if (regions.left.length > 0) {
    parts.push(stickyHeaderRegion("left", headerCells, columns, regions.left, headerId, label));
  }
  if (regions.scroll.length > 0) {
    const scroll = stickyHeaderRegion(
      "scroll",
      headerCells,
      columns,
      regions.scroll,
      headerId,
      label,
    );
    parts.push(
      NativeScrollArea(
        cleanProps({
          children: scroll,
          label: `${label} scroll columns viewport`,
          offsetColumn: boundedTableOffset(offsetColumn),
          style: mergeLayout(undefined, {
            direction: "row",
            width: cells(
              Math.max(1, regions.viewportWidth - regions.leftWidth - regions.rightWidth),
            ),
            height: cells(1),
            overflow: "scroll",
          }),
        }),
      ),
    );
  }
  if (regions.right.length > 0) {
    parts.push(stickyHeaderRegion("right", headerCells, columns, regions.right, headerId, label));
  }
  return parts;
}

function tableRegionWidth(
  columns: readonly TableColumnEntry[],
  indexes: readonly number[],
): number {
  return indexes.reduce((sum, index) => sum + tableColumnResolvedWidth(columns[index]), 0);
}

function stickyHeaderRegion(
  side: "left" | "scroll" | "right",
  headerCells: readonly UIElement[],
  columns: readonly TableColumnEntry[],
  indexes: readonly number[],
  headerId: UIKey | undefined,
  label: string,
): UIElement {
  const children = indexes
    .map((index) => headerCells[index])
    .filter((cell): cell is UIElement => cell !== undefined);
  const width = indexes.reduce((sum, index) => sum + tableColumnResolvedWidth(columns[index]), 0);
  return NativeView(
    cleanProps({
      children,
      label: `${label} ${side} columns`,
      style: mergeLayout(undefined, {
        direction: "row",
        width: cells(Math.max(1, width)),
        height: cells(1),
        overflow: "clip",
      }),
      semantics: withRole(
        withRelationships(undefined, headerId === undefined ? [] : [headerId]),
        "region",
        `${label} ${side} columns`,
      ),
    }),
  );
}

function tableColumnResolvedWidth(entry: TableColumnEntry | undefined): number {
  return entry?.layout.resolvedWidth ?? entry?.layout.width ?? 1;
}

function tableResizeHandle(options: {
  readonly column: TableColumn;
  readonly headerCellId: UIKey | undefined;
  readonly label: string;
  readonly resizeCommandId: string;
  readonly resizeStep: number;
}): UIElement {
  const { column, headerCellId, label, resizeCommandId, resizeStep } = options;
  const id = headerCellId === undefined ? undefined : suffixedId(headerCellId, "resize");
  const commandId = column.resizeCommandId ?? resizeCommandId;
  const step = boundedInteger(column.resizeStep ?? resizeStep, 1);
  const actionId = id === undefined ? undefined : suffixedId(id, "action");
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: Text({ text: UI_THEME_GLYPHS.border.unicode, glyph: "border" }),
      style: mergeInteraction(
        mergeLayout(undefined, { width: cells(1), height: cells(1), overflow: "clip" }),
        { disabled: false, focusable: true },
      ),
      semantics: withRole(
        {
          description: `resize ${column.label} by ${String(step)} cells`,
          value: String(step),
        },
        "separator",
        `${label} ${column.label} resize handle`,
      ),
      bindings: [
        createActionBinding({
          ...(actionId === undefined ? {} : { actionId }),
          commandId,
          title: `resize ${column.label}`,
          keyboardRoutes: [
            { keys: ["ArrowLeft"] },
            { keys: ["ArrowRight"] },
            { keys: ["Home"] },
            { keys: ["Escape"] },
          ],
          pointerRoutes: [{ gesture: "drag", button: "primary" }],
        }),
      ],
    }),
  );
}

export function responsiveSelectionCell(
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
