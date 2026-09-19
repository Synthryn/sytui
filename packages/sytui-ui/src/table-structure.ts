import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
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
import { applyPartStyle, cleanProps, sameKey, scopedNodeId } from "./component-utils.ts";
import {
  boundedColumns,
  boundedRows,
  DEFAULT_ROWS,
  responsiveMode,
  suffixedId,
} from "./catalogue/shell-policy.ts";
import { Text } from "./controls.ts";
import { UI_THEME_GLYPHS } from "./theme.ts";
import type { TablePartStyles, TableProps } from "./component-types.ts";
import type { TableSelectionSnapshot } from "./table-selection-types.ts";
import { boundedCompositeActiveOffset } from "./scroll-area.ts";

const MIN_WIDE_COLUMN_WIDTH = 10;

export interface TablePhysicalRows {
  readonly compact: boolean;
  readonly header: number;
  readonly data: number;
  readonly separator: number;
  readonly empty: number;
  readonly total: number;
}

export function tableIsCompact(
  viewportColumns: number,
  columnCount: number,
  totalWidth = viewportColumns,
): boolean {
  const viewport = boundedColumns(viewportColumns);
  const columns = Number.isSafeInteger(columnCount) ? Math.max(0, columnCount) : 0;
  if (responsiveMode(viewport) === "narrow" && totalWidth <= viewport) return true;
  return columns > Math.max(1, Math.floor(viewport / MIN_WIDE_COLUMN_WIDTH));
}

/** Physical rows emitted by the Table layout for one header and its body. */
export function tablePhysicalRows(
  compact: boolean,
  columnCount: number,
  rowCount: number,
): TablePhysicalRows {
  const columns = Number.isSafeInteger(columnCount) ? Math.max(0, columnCount) : 0;
  const rows = Number.isSafeInteger(rowCount) ? Math.max(0, rowCount) : 0;
  const rowHeight = compact ? Math.max(1, columns) : 1;
  const empty = rows === 0 ? 1 : 0;
  return Object.freeze({
    compact,
    header: rowHeight,
    data: rowHeight,
    separator: 0,
    empty,
    total: rowHeight + rows * rowHeight + empty,
  });
}

export interface TableBodyOptions {
  readonly bodyId: UIKey | undefined;
  readonly label: string;
  readonly lifecycle: readonly UIElement[];
  readonly ownerId: UIKey;
  readonly partStyles: TablePartStyles | undefined;
  readonly rangeStart: number;
  readonly rowChildren: readonly UIElement[];
  readonly surfaceDisabled: boolean;
  readonly visibleRows: readonly TableProps["rows"][number][];
  readonly visibleSeparators: readonly UIElement[];
  readonly offsetColumn: number;
  readonly offsetRow: number;
  readonly scrollable: boolean;
}

export function tableBody(options: TableBodyOptions): UIElement {
  const {
    bodyId,
    label,
    lifecycle,
    ownerId,
    partStyles,
    rangeStart,
    rowChildren,
    surfaceDisabled,
    visibleRows,
    visibleSeparators,
    offsetColumn,
    offsetRow,
    scrollable,
  } = options;
  const rowIds = visibleRows
    .map((row, offset) => scopedNodeId(ownerId, "table-row", row.id, rangeStart + offset))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);
  const separatorIds = visibleSeparators
    .map((separator) => elementId(separator))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);
  const lifecycleIds = lifecycle
    .map((state) => elementId(state))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);
  const props = cleanProps({
    ...(bodyId === undefined ? {} : { id: bodyId }),
    label: `${label} body`,
    className: partStyles?.body?.className,
    children:
      rowChildren.length === 0
        ? lifecycle
        : [...tableBodyRows(rowChildren, visibleSeparators), ...lifecycle],
    style: mergeInteraction(
      mergeUIStyle(
        mergeLayout(undefined, { direction: "column", overflow: "clip" }),
        partStyles?.body?.style,
      ),
      { disabled: surfaceDisabled, focusable: false },
    ),
    semantics: withRole(
      withRelationships(undefined, [...rowIds, ...separatorIds, ...lifecycleIds]),
      "region",
      `${label} body`,
    ),
  });
  if (!scrollable) return NativeView(props);
  return NativeScrollArea(
    cleanProps({
      ...props,
      offsetColumn,
      offsetRow,
      style: mergeInteraction(
        mergeUIStyle(
          mergeLayout(undefined, {
            direction: "column",
            height: fraction(1),
            overflow: "scroll",
          }),
          partStyles?.body?.style,
        ),
        { disabled: surfaceDisabled, focusable: false },
      ),
    }),
  );
}

function tableBodyRows(
  rowChildren: readonly UIElement[],
  separators: readonly UIElement[],
): readonly UIElement[] {
  const children: UIElement[] = [];
  for (let index = 0; index < rowChildren.length; index += 1) {
    const separator = separators[index];
    if (separator !== undefined) children.push(separator);
    const row = rowChildren[index];
    if (row !== undefined) children.push(row);
  }
  return children;
}

export function elementId(element: UIElement): UIKey | undefined {
  const id = element.props.id;
  return typeof id === "string" || typeof id === "number" || typeof id === "bigint"
    ? id
    : undefined;
}

export function boundedTableOffset(value: number): number {
  if (!Number.isSafeInteger(value)) return 0;
  return Math.min(1_000_000, Math.max(0, value));
}

export interface TableSeparatorOptions {
  readonly label: string;
  readonly ownerId: UIKey;
  readonly headerId: UIKey | undefined;
  readonly rows: readonly TableProps["rows"][number][];
  readonly rangeStart: number;
  readonly partStyles: TablePartStyles | undefined;
  readonly width?: ReturnType<typeof cells> | ReturnType<typeof fraction>;
}

export function tableSeparators(options: TableSeparatorOptions): readonly UIElement[] {
  const { label, ownerId, headerId, rows, rangeStart, partStyles, width } = options;
  if (rows.length === 0) return [];
  const separators: UIElement[] = [
    tableSeparator(
      label,
      ownerId,
      JSON.stringify(["header-to-row", String(rows[0]?.id)]),
      0,
      headerId,
      scopedNodeId(ownerId, "table-row", rows[0]?.id, rangeStart),
      partStyles,
      width,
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
        JSON.stringify(["row-to-row", String(previous.id), String(current.id)]),
        rangeStart + offset,
        scopedNodeId(ownerId, "table-row", previous.id, rangeStart + offset - 1),
        scopedNodeId(ownerId, "table-row", current.id, rangeStart + offset),
        partStyles,
        width,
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
  width: ReturnType<typeof cells> | ReturnType<typeof fraction> | undefined,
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
      mergeLayout(undefined, {
        width: width ?? fraction(1),
        height: cells(0),
        overflow: "clip",
      }),
      partStyles?.separator?.style,
    ),
    semantics: withRole(
      withRelationships({ value: UI_THEME_GLYPHS.border.unicode }, relationships),
      "separator",
      `${label} separator`,
    ),
  });
}

export function tableState(
  label: string,
  kind: "empty" | "loading",
  message: string,
  ownerId: UIKey,
  partStyles: TablePartStyles | undefined,
): UIElement {
  const id = suffixedId(ownerId, kind);
  const stateLabel = `${label} ${kind}`;
  const state = Text({
    ...(id === undefined ? {} : { id }),
    text: message,
    label: stateLabel,
    tone: kind === "loading" ? "accent" : "muted",
    semantics: withRole(
      { value: message, live: kind === "loading" ? "polite" : "off" },
      "status",
      stateLabel,
    ),
  });
  return applyPartStyle(state, partStyles?.[kind]);
}

export function fixedCellHeight(style: TableProps["style"]): number | undefined {
  const height = style?.layout?.height;
  return height?.kind === "cells" && Number.isSafeInteger(height.value) ? height.value : undefined;
}

export function tableActiveScrollOffset(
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
  const physicalRows = tablePhysicalRows(compact, columnCount, totalRows);
  const rowHeight = physicalRows.data;
  const leadingRows = stickyHeader ? 0 : physicalRows.header;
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

export function selectedTableRowLabel(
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
