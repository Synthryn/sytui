import type { ControllerSnapshot, SelectionSnapshot } from "@sytui/controllers";
import type { UIKey } from "@sytui/jsx";
import { collectionActionMatches } from "./collection-action-matching.ts";
import { isTableSelectionSnapshot, type TableSelectionSnapshot } from "./table-selection-types.ts";

export interface TableActionTarget {
  readonly rowIndex?: number;
  readonly rowId?: string;
  readonly columnIndex?: number;
  readonly columnId?: string;
  readonly cellColumnIndex?: number;
}

export function isTableSnapshot(snapshot: ControllerSnapshot): snapshot is TableSelectionSnapshot {
  return isSelectionSnapshot(snapshot) && isTableSelectionSnapshot(snapshot);
}

export function tableTargetForAction(
  snapshot: TableSelectionSnapshot,
  actionId: UIKey,
  nodeId: UIKey,
): TableActionTarget | undefined {
  for (let rowIndex = 0; rowIndex < snapshot.items.length; rowIndex += 1) {
    const row = snapshot.items[rowIndex];
    if (
      row !== undefined &&
      collectionActionMatches(String(actionId), nodeId, "table-row", row.id, rowIndex)
    ) {
      return { rowIndex, rowId: row.id };
    }
  }
  for (let columnIndex = 0; columnIndex < snapshot.columns.length; columnIndex += 1) {
    const column = snapshot.columns[columnIndex];
    if (
      column !== undefined &&
      collectionActionMatches(String(actionId), nodeId, "table-column", column.id, columnIndex)
    ) {
      return { columnIndex, columnId: column.id };
    }
  }
  for (let rowIndex = 0; rowIndex < snapshot.items.length; rowIndex += 1) {
    const row = snapshot.items[rowIndex];
    if (row === undefined) continue;
    for (let columnIndex = 0; columnIndex < snapshot.columns.length; columnIndex += 1) {
      const column = snapshot.columns[columnIndex];
      if (
        column !== undefined &&
        collectionActionMatches(
          String(actionId),
          nodeId,
          "table-cell",
          JSON.stringify([row.id, column.id]),
          rowIndex,
        )
      ) {
        return {
          rowIndex,
          rowId: row.id,
          columnIndex,
          columnId: column.id,
          cellColumnIndex: columnIndex,
        };
      }
    }
  }
  return undefined;
}

export function matchingSelectionSnapshot<Snapshot extends SelectionSnapshot>(
  snapshot: Snapshot,
  itemIds: readonly UIKey[],
): Snapshot | undefined {
  if (snapshot.items.length !== itemIds.length) return undefined;
  for (let index = 0; index < itemIds.length; index += 1) {
    if (snapshot.items[index]?.id !== String(itemIds[index])) return undefined;
  }
  return snapshot;
}

function isSelectionSnapshot(snapshot: ControllerSnapshot): snapshot is SelectionSnapshot {
  return "kind" in snapshot && snapshot.kind === "selection";
}
