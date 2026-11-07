import type { TableProps } from "./component-types.ts";
import type { TableColumnEntry } from "./table-layout-types.ts";

/** Keep a hostile column declaration below the shared mutation budget. */
export const MAX_TABLE_COLUMNS = 128;

export function uniqueTableColumns(columns: TableProps["columns"]): readonly TableColumnEntry[] {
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

export function uniqueTableRows(rows: TableProps["rows"]): TableProps["rows"] {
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

export function boundedStickyColumnCount(value: number | undefined, columnCount: number): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(columnCount, Math.max(0, Math.floor(value)));
}
