import type { SelectionSnapshot } from "@sytui/controllers";

/**
 * The table UI only needs this structural view of a controller snapshot. Keep
 * it local so source builds remain compatible with an older controller bundle
 * while the table-specific public types are being rolled forward.
 */
export interface TableSelectionSnapshot extends SelectionSnapshot {
  readonly columns: readonly TableSelectionColumn[];
  readonly cursorType: "cell" | "row" | "column" | "none";
  readonly activeCell: TableSelectionCell | null;
  readonly activeColumnId: string | null;
  readonly selectedColumnIds: readonly string[];
  readonly selectedCells: readonly TableSelectionCell[];
  readonly viewport: TableSelectionViewport;
  readonly visibleColumnIndices: readonly number[];
}

export interface TableSelectionColumn {
  readonly id: string;
  readonly label?: string;
  readonly disabled?: boolean;
}

export interface TableSelectionCell {
  readonly rowId: string;
  readonly columnId: string;
}

export interface TableSelectionViewport {
  readonly rowOffset: number;
  readonly columnOffset: number;
  readonly rowCount: number;
  readonly columnCount: number;
}

export function isTableSelectionSnapshot(
  snapshot: SelectionSnapshot,
): snapshot is TableSelectionSnapshot {
  return (
    "columns" in snapshot &&
    Array.isArray(snapshot.columns) &&
    "cursorType" in snapshot &&
    "activeCell" in snapshot &&
    "selectedColumnIds" in snapshot &&
    "selectedCells" in snapshot &&
    "viewport" in snapshot &&
    "visibleColumnIndices" in snapshot
  );
}
