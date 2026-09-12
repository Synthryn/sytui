import {
  createViewportElement,
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import {
  cells,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRole,
} from "./component-helpers.ts";
import { boundedComponentId, cleanProps } from "./component-utils.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { mergeUIClassName } from "./theme.ts";

/** Keep hostile track declarations below the native layout limits. */
export const MAX_GRID_TRACKS = 64;
/** Keep one Grid render below the retained scene budget. */
export const MAX_GRID_ITEMS = 512;
export const MAX_GRID_DIMENSION = 32_768;

/** A terminal-cell grid track. Numbers are fixed cell tracks. */
export type GridTrack =
  | number
  | Readonly<{ readonly kind: "cells" | "fixed"; readonly value: number }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>
  | Readonly<{ readonly kind: "auto" }>;

/** One-based placement in the explicit grid. */
export interface GridPlacement {
  readonly row?: number;
  readonly column?: number;
  readonly rowStart?: number;
  readonly rowEnd?: number;
  readonly columnStart?: number;
  readonly columnEnd?: number;
  readonly rowSpan?: number;
  readonly columnSpan?: number;
}

export type GridPartStyles = UIPartStyles<"root" | "row" | "cell" | "item">;

/** Caller-owned content and optional one-based placement. */
export interface GridItem extends GridPlacement {
  readonly children?: UIChild;
  readonly child?: UIChild;
  readonly content?: UIChild;
  readonly element?: UIChild;
  readonly placement?: GridPlacement;
  readonly id?: UIKey;
  readonly className?: UICommonProps["className"];
  readonly style?: UICommonProps["style"];
}

/** Make an item descriptor for the `items` form of {@link Grid}. */
export function GridItem(props: GridItem): GridItem {
  return Object.freeze({ ...props });
}

/** Compatibility spelling for callers that describe visual cells. */
export const GridCell = GridItem;

export interface GridProps extends UICommonProps {
  readonly label?: string;
  /** Explicit column tracks, in terminal cells or bounded flexible units. */
  readonly columns?: readonly GridTrack[];
  /** Explicit row tracks, in terminal cells or bounded flexible units. */
  readonly rows?: readonly GridTrack[];
  /** Alias names useful when `columns` is used for the viewport width. */
  readonly columnTracks?: readonly GridTrack[];
  readonly rowTracks?: readonly GridTrack[];
  readonly gap?: number;
  readonly rowGap?: number;
  readonly columnGap?: number;
  /** Optional viewport width used to resolve flexible tracks and narrow bounds. */
  readonly viewportColumns?: number;
  readonly viewportRows?: number;
  /** Explicit items are laid out before unplaced `children`, in source order. */
  readonly items?: readonly GridItem[];
  readonly partStyles?: GridPartStyles;
}

interface ResolvedTrack {
  readonly size: number;
  readonly fraction: number;
}

interface ResolvedItem extends GridItem {
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly rowSpan: number;
  readonly columnSpan: number;
  readonly sourceIndex: number;
}

interface NormalizedGrid {
  readonly columns: readonly ResolvedTrack[];
  readonly columnGap: number;
  readonly items: readonly ResolvedItem[];
  readonly label: string;
  readonly rootStyle: UICommonProps["style"];
  readonly rowGap: number;
  readonly rows: readonly ResolvedTrack[];
  readonly source: Omit<GridProps, "children" | "columns" | "rows" | "items" | "partStyles">;
  readonly partStyles: GridPartStyles | undefined;
}

/**
 * A generic terminal-cell layout Grid. It deliberately lowers to ordinary
 * row/column views; the Rust layout adapter remains the only geometry solver.
 */
export const Grid: CatalogueComponent<GridProps> = (props: GridProps): UIElement => {
  const viewportColumns = props.viewportColumns;
  if (viewportColumns !== undefined) return renderGrid({ ...props, viewportColumns });
  const fallback = renderGrid({ ...props, viewportColumns: boundedColumns(undefined) });
  return createViewportElement(
    ({ viewport }) =>
      renderGrid({
        ...props,
        viewportColumns: viewport.columns,
        viewportRows: props.viewportRows ?? viewport.rows,
      }),
    undefined,
    fallback.key,
    fallback,
  );
};

function renderGrid(props: GridProps & { readonly viewportColumns: number }): UIElement {
  const normalized = normalizeGrid(props);
  const rows = normalized.rows.map((row, rowIndex) =>
    renderGridRow(normalized, rowIndex, row.size),
  );
  const rootStyle = mergeLayout(normalized.rootStyle, {
    direction: normalized.rootStyle?.layout?.direction ?? "column",
    width: normalized.rootStyle?.layout?.width ?? { kind: "fraction", weight: 1 },
    overflow: normalized.rootStyle?.layout?.overflow ?? "clip",
    gap: normalized.rootStyle?.layout?.gap ?? normalized.rowGap,
  });
  return NativeView(
    cleanProps({
      ...normalized.source,
      children: rows,
      className: mergeUIClassName(
        normalized.source.className,
        normalized.partStyles?.root?.className,
      ),
      label: normalized.label,
      style: rootStyle,
      semantics: withRole(
        {
          ...normalized.source.semantics,
          value: normalized.source.semantics?.value ?? `${normalized.items.length} grid items`,
        },
        "region",
        normalized.label,
      ),
    }),
  );
}

function normalizeGrid(props: GridProps & { readonly viewportColumns: number }): NormalizedGrid {
  const {
    children,
    columns: sourceColumns,
    rows: sourceRows,
    columnTracks,
    rowTracks,
    gap,
    rowGap,
    columnGap,
    viewportColumns,
    viewportRows,
    items: sourceItems,
    partStyles,
    label: sourceLabel = "grid",
    style,
    ...source
  } = props;
  const columnGapValue = boundedDimension(columnGap ?? gap, 0);
  const rowGapValue = boundedDimension(rowGap ?? gap, 0);
  const rawItems: GridItem[] = [
    ...(sourceItems ?? []).slice(0, MAX_GRID_ITEMS).map(normalizeItem),
    ...flattenChildren(children)
      .slice(0, MAX_GRID_ITEMS)
      .map((child) => ({ children: child })),
  ].slice(0, MAX_GRID_ITEMS);
  const requestedColumns = sourceColumns ?? columnTracks;
  const requestedRows = sourceRows ?? rowTracks;
  const columnCount = boundedTrackCount(requestedColumns?.length ?? 0, rawItems);
  const rowCount = boundedRowCount(requestedRows?.length ?? 0, rawItems, columnCount);
  const columns = resolveTracks(
    requestedColumns ?? [1],
    boundedColumns(viewportColumns),
    columnGapValue,
    columnCount,
  );
  const rows = resolveTracks(
    requestedRows ?? [1],
    boundedDimension(viewportRows, Math.max(1, rowCount)),
    rowGapValue,
    rowCount,
  );
  const placements = placeItems(rawItems, rows.length, columns.length);
  const resolvedRows =
    rows.length >= placements.rowCount ? rows : extendTracks(rows, placements.rowCount);
  return {
    columns,
    columnGap: columnGapValue,
    items: placements.items,
    label: boundedLabel(sourceLabel),
    rootStyle: mergeUIStyle(style, partStyles?.root?.style),
    rowGap: rowGapValue,
    rows: resolvedRows,
    source: {
      ...source,
      id: props.id,
      bindings: props.bindings,
      className: props.className,
      semantics: props.semantics,
    },
    partStyles,
  };
}

function renderGridRow(grid: NormalizedGrid, rowIndex: number, rowHeight: number): UIElement {
  const children: UIElement[] = [];
  const ownsRowSpan = grid.items.some(
    (candidate) => candidate.rowIndex === rowIndex && candidate.rowSpan > 1,
  );
  let columnIndex = 0;
  while (columnIndex < grid.columns.length) {
    const item = grid.items.find(
      (candidate) => candidate.rowIndex === rowIndex && candidate.columnIndex === columnIndex,
    );
    if (item !== undefined) {
      children.push(renderGridItem(grid, item, ownsRowSpan && item.rowSpan === 1));
      columnIndex += item.columnSpan;
      continue;
    }
    if (
      grid.items.some(
        (candidate) =>
          rowIndex >= candidate.rowIndex &&
          rowIndex < candidate.rowIndex + candidate.rowSpan &&
          columnIndex >= candidate.columnIndex &&
          columnIndex < candidate.columnIndex + candidate.columnSpan,
      )
    ) {
      children.push(renderGridSpacer(grid.columns[columnIndex]?.size ?? 1, rowHeight));
      columnIndex += 1;
      continue;
    }
    children.push(
      renderGridCell(grid, rowIndex, columnIndex, grid.columns[columnIndex]?.size ?? 1, rowHeight),
    );
    columnIndex += 1;
  }
  const rowSourceStyle = grid.partStyles?.row?.style;
  const rowStyle = mergeLayout(rowSourceStyle, {
    direction: rowSourceStyle?.layout?.direction ?? "row",
    height: rowSourceStyle?.layout?.height ?? cells(rowHeight),
    gap: rowSourceStyle?.layout?.gap ?? grid.columnGap,
    // A spanning item is owned by its first row, so that row must not clip
    // the item's full footprint. The grid root remains the safety boundary.
    overflow: rowSourceStyle?.layout?.overflow ?? (ownsRowSpan ? "visible" : "clip"),
  });
  const id =
    grid.source.id === undefined
      ? undefined
      : boundedComponentId(`${String(grid.source.id)}:row-${String(rowIndex)}`);
  return NativeView(
    cleanProps({
      id,
      children,
      className: mergeUIClassName(undefined, grid.partStyles?.row?.className),
      style: rowStyle,
    }),
  );
}

function renderGridSpacer(width: number, height: number): UIElement {
  return NativeView(
    cleanProps({
      style: mergeLayout(undefined, {
        width: cells(width),
        height: cells(height),
        overflow: "clip",
      }),
    }),
  );
}

function renderGridItem(grid: NormalizedGrid, item: ResolvedItem, clipToTrack: boolean): UIElement {
  const width = spanSize(grid.columns, item.columnIndex, item.columnSpan, grid.columnGap);
  const height = spanSize(grid.rows, item.rowIndex, item.rowSpan, grid.rowGap);
  const style = mergeUIStyle(item.style, grid.partStyles?.item?.style);
  const itemStyle = mergeLayout(style, {
    width: style?.layout?.width ?? cells(width),
    height: style?.layout?.height ?? cells(height),
    overflow: style?.layout?.overflow ?? "clip",
  });
  const id = item.id === undefined ? undefined : boundedComponentId(String(item.id));
  const rendered = NativeView(
    cleanProps({
      id,
      children: item.children ?? item.child ?? item.content ?? item.element,
      className: mergeUIClassName(item.className, grid.partStyles?.item?.className),
      style: mergeInteraction(itemStyle, { disabled: false, focusable: false }),
    }),
  );
  if (!clipToTrack) return rendered;
  return NativeView(
    cleanProps({
      children: rendered,
      style: mergeLayout(undefined, {
        width: cells(width),
        height: cells(height),
        overflow: "clip",
      }),
    }),
  );
}

function renderGridCell(
  grid: NormalizedGrid,
  rowIndex: number,
  columnIndex: number,
  width: number,
  height: number,
): UIElement {
  const style = mergeUIStyle(undefined, grid.partStyles?.cell?.style);
  const cellStyle = mergeLayout(style, {
    width: style?.layout?.width ?? cells(width),
    height: style?.layout?.height ?? cells(height),
    overflow: style?.layout?.overflow ?? "clip",
  });
  const owner = grid.source.id === undefined ? undefined : String(grid.source.id);
  const id =
    owner === undefined
      ? undefined
      : boundedComponentId(`${owner}:cell-${rowIndex}-${columnIndex}`);
  return NativeView(
    cleanProps({
      id,
      className: mergeUIClassName(undefined, grid.partStyles?.cell?.className),
      style: mergeInteraction(cellStyle, { disabled: true, focusable: false }),
    }),
  );
}

function resolveTracks(
  input: readonly GridTrack[],
  available: number,
  gap: number,
  count: number,
): readonly ResolvedTrack[] {
  const tracks = input.slice(0, count).map(normalizeTrack);
  while (tracks.length < count) tracks.push({ kind: "auto" });
  const usable = Math.max(tracks.length, available - gap * Math.max(0, tracks.length - 1));
  const fixed = tracks.reduce((sum, track) => sum + (track.kind === "fixed" ? track.value : 0), 0);
  const flexibleWeight = tracks.reduce((sum, track) => sum + trackWeight(track), 0);
  const remaining = Math.max(0, usable - fixed);
  let distributed = 0;
  return tracks.map((track, index) => {
    const size =
      track.kind === "fixed"
        ? track.value
        : flexibleWeight === 0
          ? 1
          : index === tracks.length - 1
            ? Math.max(1, remaining - distributed)
            : Math.max(1, Math.floor((remaining * trackWeight(track)) / flexibleWeight));
    distributed += track.kind === "fixed" ? 0 : size;
    return {
      size: boundedDimension(size, 1),
      fraction: track.kind === "fraction" ? track.weight : 0,
    };
  });
}

function trackWeight(
  track:
    | { readonly kind: "fixed"; readonly value: number }
    | { readonly kind: "fraction"; readonly weight: number }
    | { readonly kind: "auto" },
): number {
  return track.kind === "fraction" ? track.weight : track.kind === "auto" ? 1 : 0;
}

function normalizeTrack(
  track: GridTrack,
):
  | { readonly kind: "fixed"; readonly value: number }
  | { readonly kind: "fraction"; readonly weight: number }
  | { readonly kind: "auto" } {
  if (typeof track === "number") return { kind: "fixed", value: boundedDimension(track, 1) };
  if (track.kind === "auto") return track;
  if (track.kind === "fraction") {
    return { kind: "fraction", weight: boundedDimension(track.weight, 1) };
  }
  return { kind: "fixed", value: boundedDimension(track.value, 1) };
}

function placeItems(
  source: readonly GridItem[],
  rowCount: number,
  columnCount: number,
): { readonly items: readonly ResolvedItem[]; readonly rowCount: number } {
  const occupancy: boolean[][] = Array.from({ length: rowCount }, () =>
    Array.from({ length: columnCount }, () => false),
  );
  const placed: ResolvedItem[] = [];
  let maxRow = rowCount;
  for (const [sourceIndex, item] of source.entries()) {
    const span = placementSpan(item);
    let candidate = explicitPosition(item, span, maxRow, columnCount);
    if (candidate === undefined || !fits(occupancy, candidate.row, candidate.column, span)) {
      candidate = firstFree(occupancy, span, columnCount);
    }
    if (candidate === undefined) break;
    while (occupancy.length < candidate.row + span.rowSpan) {
      occupancy.push(Array.from({ length: columnCount }, () => false));
    }
    maxRow = Math.max(maxRow, candidate.row + span.rowSpan);
    occupy(occupancy, candidate.row, candidate.column, span);
    placed.push({
      ...item,
      ...span,
      rowIndex: candidate.row,
      columnIndex: candidate.column,
      sourceIndex,
    });
  }
  return { items: Object.freeze(placed), rowCount: maxRow };
}

function explicitPosition(
  item: GridItem,
  span: { readonly rowSpan: number; readonly columnSpan: number },
  rowCount: number,
  columnCount: number,
): { readonly row: number; readonly column: number } | undefined {
  const row = item.rowStart ?? item.row ?? item.placement?.rowStart ?? item.placement?.row;
  const column =
    item.columnStart ?? item.column ?? item.placement?.columnStart ?? item.placement?.column;
  if (row === undefined && column === undefined) return undefined;
  return {
    row: boundedIndex(row ?? 1, rowCount),
    column: boundedIndex(column ?? 1, columnCount),
  };
}

function firstFree(
  occupancy: readonly boolean[][],
  span: { readonly rowSpan: number; readonly columnSpan: number },
  columnCount: number,
): { readonly row: number; readonly column: number } | undefined {
  // Overflow is dropped at the same 64-track boundary used by rendering.
  for (let row = 0; row < MAX_GRID_TRACKS; row += 1) {
    for (let column = 0; column < columnCount; column += 1) {
      if (fits(occupancy, row, column, span)) return { row, column };
    }
  }
  return undefined;
}

function fits(
  occupancy: readonly boolean[][],
  row: number,
  column: number,
  span: { readonly rowSpan: number; readonly columnSpan: number },
): boolean {
  if (row < 0 || row + span.rowSpan > MAX_GRID_TRACKS) return false;
  if (column + span.columnSpan > (occupancy[0]?.length ?? 0)) return false;
  for (let y = row; y < row + span.rowSpan; y += 1) {
    for (let x = column; x < column + span.columnSpan; x += 1) {
      if (occupancy[y]?.[x]) return false;
    }
  }
  return true;
}

function occupy(
  occupancy: boolean[][],
  row: number,
  column: number,
  span: { readonly rowSpan: number; readonly columnSpan: number },
): void {
  for (let y = row; y < row + span.rowSpan; y += 1) {
    const line = occupancy[y];
    if (line === undefined) continue;
    for (let x = column; x < column + span.columnSpan; x += 1) line[x] = true;
  }
}

function placementSpan(item: GridItem): { readonly rowSpan: number; readonly columnSpan: number } {
  const placement = item.placement;
  return {
    rowSpan: boundedSpan(
      item.rowSpan ?? placement?.rowSpan,
      item.rowStart ?? placement?.rowStart,
      item.rowEnd ?? placement?.rowEnd,
    ),
    columnSpan: boundedSpan(
      item.columnSpan ?? placement?.columnSpan,
      item.columnStart ?? placement?.columnStart,
      item.columnEnd ?? placement?.columnEnd,
    ),
  };
}

function normalizeItem(item: GridItem): GridItem {
  return { ...item.placement, ...item };
}

function boundedSpan(
  value: number | undefined,
  start: number | undefined,
  end: number | undefined,
): number {
  const requested = value ?? (start !== undefined && end !== undefined ? end - start : 1);
  return Number.isSafeInteger(requested) ? Math.min(MAX_GRID_TRACKS, Math.max(1, requested)) : 1;
}

function spanSize(
  tracks: readonly ResolvedTrack[],
  start: number,
  span: number,
  gap: number,
): number {
  return tracks
    .slice(start, start + span)
    .reduce(
      (sum, track) => sum + track.size,
      gap * Math.max(0, Math.min(span, tracks.length - start) - 1),
    );
}

function extendTracks(tracks: readonly ResolvedTrack[], count: number): readonly ResolvedTrack[] {
  const result = [...tracks];
  while (result.length < Math.min(MAX_GRID_TRACKS, count)) result.push({ size: 1, fraction: 0 });
  return result;
}

function boundedTrackCount(requested: number, items: readonly GridItem[]): number {
  if (requested > 0) return Math.min(MAX_GRID_TRACKS, requested);
  return Math.max(1, Math.min(MAX_GRID_TRACKS, items.length === 0 ? 1 : items.length));
}

function boundedRowCount(requested: number, items: readonly GridItem[], columns: number): number {
  if (requested > 0) return Math.min(MAX_GRID_TRACKS, requested);
  return Math.max(1, Math.min(MAX_GRID_TRACKS, Math.ceil(Math.max(1, items.length) / columns)));
}

function boundedIndex(value: number, count: number): number {
  return Number.isSafeInteger(value) ? Math.min(Math.max(0, value - 1), Math.max(0, count - 1)) : 0;
}

function boundedDimension(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isSafeInteger(value)) return Math.max(1, fallback);
  return Math.min(MAX_GRID_DIMENSION, Math.max(0, value));
}

function boundedLabel(value: string): string {
  return value.length > 4_096 ? value.slice(0, 4_096) : value;
}

function flattenChildren(value: UIChild | undefined): UIChild[] {
  if (value === undefined || value === null || typeof value === "boolean") return [];
  if (isUIChildArray(value)) {
    const result: UIChild[] = [];
    for (const child of value) result.push(...flattenChildren(child));
    return result;
  }
  return [value];
}

function isUIChildArray(value: UIChild): value is readonly UIChild[] {
  return Array.isArray(value);
}
