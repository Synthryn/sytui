import type {
  DataGridCell,
  DataGridCellMap,
  DataGridColumn,
  DataGridProps,
  DataGridRichCell,
  DataGridRow,
} from "./data-grid.ts";
import { MAX_DATA_GRID_QUERY_ROWS } from "./data-grid-source.ts";
import type { UIElement } from "@sytui/jsx";
import { tableCell } from "./component-utils.ts";

/** Eager queries must stay inside the same bound as a source-owned window. */
export const MAX_DATA_GRID_EAGER_ROWS = MAX_DATA_GRID_QUERY_ROWS;
const MAX_DATA_GRID_COLUMN_WIDTH = 512;
const MAX_DATA_GRID_FILTER_LENGTH = 4_096;
const MAX_DATA_GRID_COMPARE_LENGTH = 4_096;
export const MAX_DATA_GRID_COLUMNS = 256;

export function boundedSortDirection(
  value: DataGridProps["sortDirection"],
): "ascending" | "descending" | undefined {
  switch (value) {
    case "ascending":
    case "asc":
      return "ascending";
    case "descending":
    case "desc":
      return "descending";
    case undefined:
      return undefined;
  }
}

export function sortDataGridRows(
  rows: readonly DataGridRow[],
  columns: readonly DataGridColumn[],
  sortColumnId: string | undefined,
  direction: "ascending" | "descending" | undefined,
): readonly DataGridRow[] {
  if (sortColumnId === undefined || direction === undefined) return rows;
  const columnIndex = columns.findIndex(
    (column) => column.id === sortColumnId && column.sortable !== false,
  );
  if (columnIndex < 0 || rows.length < 2) return rows;

  assertEagerDataGridRowsBounded(rows, "sorting");
  const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
  const indexedRows = rows.map((row, index) => ({ row, index }));
  indexedRows.sort((left, right) => {
    const leftCell = dataGridCellAt(left.row.cells, sortColumnId, columnIndex);
    const rightCell = dataGridCellAt(right.row.cells, sortColumnId, columnIndex);
    const compared = compareDataGridCells(leftCell, rightCell, collator);
    if (compared !== 0) {
      const hasEmptyCell = dataGridCellIsEmpty(leftCell) || dataGridCellIsEmpty(rightCell);
      return hasEmptyCell || direction === "ascending" ? compared : -compared;
    }
    return left.index - right.index;
  });
  return indexedRows.map(({ row }) => row);
}

/** Read an array- or column-keyed cell without materializing the other cells. */
export function dataGridCellAt(
  cells: readonly DataGridCell[] | DataGridCellMap,
  columnId: string,
  columnIndex: number,
): DataGridCell {
  if (isDataGridCellArray(cells)) return cells.at(columnIndex) ?? undefined;
  return cells[columnId] ?? undefined;
}

/** Convert a cell to bounded text for sorting, filtering and accessibility. */
export function dataGridCellText(value: DataGridCell): string {
  return boundedDataGridTextValue(value);
}

function compareDataGridCells(
  left: DataGridCell,
  right: DataGridCell,
  collator: Intl.Collator,
): number {
  const leftValue = dataGridCellSortValue(left);
  const rightValue = dataGridCellSortValue(right);
  const leftText = dataGridCellText(leftValue).slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
  const rightText = dataGridCellText(rightValue).slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
  const leftEmpty = dataGridCellIsEmpty(leftValue);
  const rightEmpty = dataGridCellIsEmpty(rightValue);
  if (leftEmpty || rightEmpty) {
    if (leftEmpty && rightEmpty) return 0;
    return leftEmpty ? 1 : -1;
  }
  if (typeof leftValue === "number" && typeof rightValue === "number") {
    if (Number.isFinite(leftValue) && Number.isFinite(rightValue)) {
      if (leftValue === rightValue) return 0;
      return leftValue < rightValue ? -1 : 1;
    }
  }
  if (typeof leftValue === "bigint" && typeof rightValue === "bigint") {
    if (leftValue === rightValue) return 0;
    return leftValue < rightValue ? -1 : 1;
  }
  return collator.compare(leftText, rightText);
}

function dataGridCellIsEmpty(value: DataGridCell): boolean {
  return value === undefined || dataGridCellText(value).length === 0;
}

function dataGridCellSortValue(value: DataGridCell): DataGridCell {
  const rich = dataGridRichCell(value);
  return rich?.sortValue ?? rich?.value ?? value;
}

export function boundedColumnWidth(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value)) return undefined;
  return Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, value));
}

export function boundedDataGridOffset(value: number): number {
  if (!Number.isSafeInteger(value)) return 0;
  return Math.min(1_000_000, Math.max(0, value));
}

export function boundedFilterQuery(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return undefined;
  return Array.from(normalized).slice(0, MAX_DATA_GRID_FILTER_LENGTH).join("");
}

export function filterDataGridRows(
  rows: readonly DataGridRow[],
  columns: readonly DataGridColumn[],
  query: string | undefined,
  columnIds: readonly string[] | undefined,
): readonly DataGridRow[] {
  if (query === undefined) return rows;
  assertEagerDataGridRowsBounded(rows, "filtering");
  const normalizedQuery = boundedDataGridText(query).toLocaleLowerCase("en-US");
  const requestedColumns = new Set<string>((columnIds ?? []).slice(0, MAX_DATA_GRID_COLUMNS));
  const indices = columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => requestedColumns.size === 0 || requestedColumns.has(column.id))
    .map(({ index }) => index);
  return rows.filter((row) => {
    if (requestedColumns.size === 0) {
      const rowLabel = boundedDataGridText(row.label ?? String(row.id));
      if (rowLabel.toLocaleLowerCase("en-US").includes(normalizedQuery)) return true;
    }
    return indices.some((index) =>
      boundedDataGridText(dataGridCellAt(row.cells, columns[index]?.id ?? String(index), index))
        .toLocaleLowerCase("en-US")
        .includes(normalizedQuery),
    );
  });
}

export function assertEagerDataGridRowsBounded(
  rows: readonly DataGridRow[],
  operation: "filtering" | "sorting" | "identity lookup",
): void {
  if (rows.length <= MAX_DATA_GRID_EAGER_ROWS) return;
  throw new RangeError(
    `DataGrid eager rows exceed ${MAX_DATA_GRID_EAGER_ROWS} rows for ${operation}; provide a source or dataSource`,
  );
}

function boundedDataGridText(value: DataGridCell | string): string {
  return dataGridCellText(value).slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
}

function boundedDataGridTextValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return tableCell(value).slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
  }
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_DATA_GRID_COLUMNS)
      .map((child) => boundedDataGridTextValue(child))
      .join("")
      .slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
  }
  if (isUIElement(value)) return uiElementText(value);
  const rich = dataGridRichCell(value);
  if (rich !== undefined) {
    const explicit = rich.text ?? rich.value;
    if (explicit !== undefined && explicit !== null) {
      return boundedDataGridTextValue(explicit);
    }
    if (rich.content !== undefined) return boundedDataGridTextValue(rich.content);
    return "";
  }
  return "";
}

function dataGridRichCell(value: unknown): DataGridRichCell | undefined {
  if (!isRecord(value) || isUIElement(value)) {
    return undefined;
  }
  if (isDataGridRichCell(value)) return value;
  return undefined;
}

function isDataGridRichCell(value: unknown): value is DataGridRichCell {
  if (!isRecord(value)) return false;
  if (
    !(
      "content" in value ||
      "text" in value ||
      "value" in value ||
      "sortValue" in value ||
      "label" in value ||
      "className" in value ||
      "style" in value ||
      "tone" in value
    )
  ) {
    return false;
  }
  return true;
}

function isDataGridCellArray(
  value: readonly DataGridCell[] | DataGridCellMap,
): value is readonly DataGridCell[] {
  return Array.isArray(value);
}

function isUIElement(value: unknown): value is UIElement {
  if (!isRecord(value)) return false;
  return (
    typeof value.kind === "string" &&
    "props" in value &&
    "children" in value &&
    Array.isArray(value.children)
  );
}

function uiElementText(element: UIElement, depth = 0): string {
  if (depth > 8) return "";
  const props = element.props;
  const propertyText =
    typeof props.text === "string"
      ? props.text
      : typeof props.value === "string"
        ? props.value
        : "";
  const childrenText = element.children
    .slice(0, MAX_DATA_GRID_COLUMNS)
    .map((child) => boundedDataGridTextValue(child))
    .join("");
  return `${propertyText}${childrenText}`.slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function dataGridValue(
  selectedLabel: string | undefined,
  activeLabel: string | undefined,
  emptyLabel: string,
  filterQuery: string | undefined,
  visibleRowCount: number,
): string {
  if (filterQuery !== undefined) {
    return `${String(visibleRowCount)} matching ${visibleRowCount === 1 ? "row" : "rows"} for ${filterQuery}`;
  }
  return selectedLabel ?? (activeLabel === "" ? undefined : activeLabel) ?? emptyLabel;
}
