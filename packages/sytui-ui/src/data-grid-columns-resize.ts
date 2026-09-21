import type { UIActionContext } from "@sytui/jsx";

import type {
  DataGridColumnDefinition,
  DataGridColumnResizeContext,
  DataGridColumnResizeInput,
  DataGridColumnState,
} from "./data-grid-columns.ts";
import {
  boundedStep,
  clampWidth,
  columnMaximum,
  columnMinimum,
  sourceColumnWidth,
} from "./data-grid-columns-layout.ts";
import { freezeColumnState, uniqueColumns } from "./data-grid-columns-state.ts";
import type { DataGridRow } from "./data-grid-types.ts";

/** Resize one column through the shared bounded keyboard/pointer policy. */
export function resizeDataGridColumn(
  state: DataGridColumnState,
  columns: readonly DataGridColumnDefinition[],
  columnId: string,
  input: DataGridColumnResizeInput,
  rows: readonly DataGridRow[] = [],
  resizeStep = 1,
): DataGridColumnState {
  const entry = uniqueColumns(columns).find((candidate) => candidate.column.id === columnId);
  const column = entry?.column;
  if (column === undefined || entry === undefined) return state;
  const current = state.widths[columnId] ?? sourceColumnWidth(column, rows, 1, entry.sourceIndex);
  const minimum = columnMinimum(column);
  const maximum = columnMaximum(column, minimum);
  const normalized = resizeIntent(
    input,
    column,
    current,
    minimum,
    maximum,
    rows,
    entry.sourceIndex,
    resizeStep,
  );
  if (normalized === undefined || normalized === current) return state;
  return freezeColumnState({
    ...state,
    widths: Object.freeze({ ...state.widths, [columnId]: normalized }),
  });
}

function resizeIntent(
  input: DataGridColumnResizeInput,
  column: DataGridColumnDefinition,
  current: number,
  minimum: number,
  maximum: number,
  rows: readonly DataGridRow[],
  sourceIndex: number,
  resizeStep: number,
): number | undefined {
  if (typeof input === "number") return clampWidth(input, minimum, maximum);
  const context = resizeContext(input);
  if (context.width !== undefined) return clampWidth(context.width, minimum, maximum);
  const key = context.key;
  if (key === "Home") {
    return clampWidth(sourceColumnWidth(column, rows, minimum, sourceIndex), minimum, maximum);
  }
  const step = boundedStep(column.resizeStep ?? resizeStep);
  if (key === "ArrowLeft") return clampWidth(current - step, minimum, maximum);
  if (key === "ArrowRight") return clampWidth(current + step, minimum, maximum);
  if (context.delta !== undefined) return clampWidth(current + context.delta, minimum, maximum);
  const delta = context.pointer?.dx ?? context.pointer?.deltaColumn;
  return delta === undefined ? undefined : clampWidth(current + delta, minimum, maximum);
}

export function resizeContext(input: DataGridColumnResizeInput): DataGridColumnResizeContext {
  if (typeof input !== "object" || input === null) return { width: input };
  const pointer = resizePointer(input.pointer);
  const phase = "phase" in input && isResizePhase(input.phase) ? input.phase : undefined;
  return {
    inputRoute: input.inputRoute,
    key: input.key,
    width: "width" in input && typeof input.width === "number" ? input.width : undefined,
    delta: "delta" in input && typeof input.delta === "number" ? input.delta : undefined,
    phase: pointer?.phase ?? phase,
    pointer,
  };
}

function resizePointer(
  pointer: UIActionContext["pointer"] | DataGridColumnResizeContext["pointer"],
): DataGridColumnResizeContext["pointer"] | undefined {
  if (pointer === undefined) return undefined;
  return {
    phase: isResizePhase(pointer.phase) ? pointer.phase : undefined,
    x: pointer.x,
    dx: pointer.dx,
    deltaColumn: pointer.deltaColumn,
  };
}

function isResizePhase(value: unknown): value is NonNullable<DataGridColumnResizeContext["phase"]> {
  return value === "cancel" || value === "move" || value === "press" || value === "release";
}
