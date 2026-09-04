import type { UIKey } from "@sytui/jsx";

import { sameKey } from "./component-utils.ts";
import type { matchingSelectionSnapshot } from "./controllers.ts";
import type { DataGridQuerySnapshot } from "./data-grid-resource.ts";
import {
  resolveDataGridColumns,
  type DataGridColumnDefinition,
  type DataGridColumnLayout,
  type DataGridColumnModel,
  type DataGridColumnState,
  type DataGridColumnStateInput,
} from "./data-grid-columns.ts";
import type { DataGridRow } from "./data-grid-types.ts";

export function activeDataGridQuery(
  snapshot: DataGridQuerySnapshot | undefined,
): DataGridQuerySnapshot["query"] {
  if (snapshot === undefined) return undefined;
  if (snapshot.kind === "loading" || snapshot.kind === "error") {
    return snapshot.retainedQuery ?? snapshot.query;
  }
  return snapshot.query;
}

export function resolveDataGridRenderColumns(
  columns: readonly DataGridColumnDefinition[],
  rows: readonly DataGridRow[],
  viewportColumns: number,
  model: DataGridColumnModel | undefined,
  state: DataGridColumnState | DataGridColumnStateInput | undefined,
  initialState: DataGridColumnStateInput | undefined,
): readonly DataGridColumnLayout[] {
  return resolveDataGridColumns(columns, {
    rows,
    state: model?.state ?? state ?? initialState,
    viewportColumns,
  });
}

export function dataGridActiveScrollOffset(
  totalRows: number,
  start: number,
  end: number,
  activeIndex: number,
  compact: boolean,
  columnCount: number,
  revealWhenAllMaterialized: boolean,
): number {
  const visible =
    activeIndex >= 0 &&
    activeIndex >= start &&
    activeIndex < end &&
    activeIndex < totalRows &&
    (revealWhenAllMaterialized || totalRows > end - start);
  if (!visible) return 0;
  const rowHeight = compact ? Math.max(1, columnCount) : 1;
  const offset = (compact ? Math.max(1, columnCount) : 1) + (activeIndex - start) * rowHeight;
  return Number.isSafeInteger(offset) ? Math.max(0, Math.min(1_000_000, offset)) : 1_000_000;
}

export function selectedDataGridRowLabel(
  rows: readonly DataGridRow[],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  selectedId: UIKey | undefined,
): string | undefined {
  const index =
    selection?.selectedIndices[0] ??
    (selectedId === undefined ? rows.findIndex((row) => row.selected === true) : -1);
  const indexed = index >= 0 ? rows[index] : undefined;
  if (indexed !== undefined && indexed.disabled !== true)
    return indexed.label ?? String(indexed.id);
  const identified =
    selectedId === undefined
      ? undefined
      : rows.find((candidate) => sameKey(candidate.id, selectedId));
  return identified === undefined || identified.disabled === true
    ? undefined
    : (identified.label ?? String(identified.id));
}
