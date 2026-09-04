import { boundedTableCount, type CompositeWindowRange } from "./composite-window.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";
import type { TableColumnEntry } from "./table-layout-types.ts";
import { isTableSelectionSnapshot, type TableSelectionSnapshot } from "./table-selection-types.ts";
import type { TableProps } from "./component-types.ts";

export function matchingTableSelectionSnapshot(
  controller: TableProps["controller"],
  rows: readonly TableProps["rows"][number][],
  columns: readonly TableColumnEntry[],
): TableSelectionSnapshot | undefined {
  if (controller === undefined || !isTableSelectionSnapshot(controller.snapshot)) return undefined;
  const selection = matchingSelectionSnapshot(
    controller.snapshot,
    rows.map((row) => row.id),
  );
  if (selection === undefined) return undefined;
  if (
    selection.columns.length !== 0 &&
    (selection.columns.length !== columns.length ||
      !selection.columns.every((column, index) => column.id === columns[index]?.layout.id))
  )
    return undefined;
  return selection;
}

export function tableColumnsForViewport(
  columns: readonly TableColumnEntry[],
  selection: TableSelectionSnapshot | undefined,
): readonly TableColumnEntry[] {
  if (
    selection === undefined ||
    selection.columns.length === 0 ||
    selection.visibleColumnIndices.length >= columns.length
  ) {
    return columns;
  }
  const visible = new Set(selection.visibleColumnIndices);
  return columns
    .filter((entry) => visible.has(entry.layout.index))
    .map((entry, index) => ({
      ...entry,
      selectionIndex: entry.layout.index,
      layout: { ...entry.layout, index },
    }));
}

export function tableControllerWindowRange(
  selection: TableSelectionSnapshot,
  totalRows: number,
  columnCount: number,
): CompositeWindowRange {
  const maximum = boundedTableCount(selection.viewport.rowCount, columnCount);
  const start = Math.min(
    Math.max(0, selection.viewport.rowOffset),
    Math.max(0, totalRows - maximum),
  );
  return { start, end: Math.min(totalRows, start + maximum) };
}
