import { SLICE_MAX_RECORDS } from "@sytui/jsx";

/**
 * Composite rows are lowered into the shared mutation budget. Keep the
 * caller's window request bounded before a row renderer can exhaust it.
 */
export const MAX_COMPOSITE_VISIBLE_ITEMS = 64;
export const DEFAULT_COMPOSITE_VISIBLE_ITEMS = 16;
const MAX_MUTATION_OPERATIONS = SLICE_MAX_RECORDS;
const TABLE_FIRST_ROW_OPERATIONS = 78;
const TABLE_COLUMN_OPERATIONS = 31;
const TABLE_ADDITIONAL_ROW_OPERATIONS = 15;
const TABLE_ADDITIONAL_COLUMN_OPERATIONS = 16;

export interface CompositeWindowRange {
  readonly start: number;
  readonly end: number;
}

export function boundedCompositeCount(value: number | undefined): number {
  if (value === undefined) return DEFAULT_COMPOSITE_VISIBLE_ITEMS;
  return Number.isSafeInteger(value)
    ? Math.min(MAX_COMPOSITE_VISIBLE_ITEMS, Math.max(1, value))
    : DEFAULT_COMPOSITE_VISIBLE_ITEMS;
}

export function boundedTableCount(value: number | undefined, columnCount: number): number {
  const requested = boundedCompositeCount(value);
  const fields = Number.isSafeInteger(columnCount) ? Math.max(0, columnCount) : 0;
  const firstRowOperations = TABLE_FIRST_ROW_OPERATIONS + fields * TABLE_COLUMN_OPERATIONS;
  const additionalRowOperations =
    TABLE_ADDITIONAL_ROW_OPERATIONS + fields * TABLE_ADDITIONAL_COLUMN_OPERATIONS;
  const remainingOperations = Math.max(0, MAX_MUTATION_OPERATIONS - firstRowOperations);
  const capacity = 1 + Math.floor(remainingOperations / Math.max(1, additionalRowOperations));
  return Math.min(requested, Math.max(1, capacity));
}

export function compositeWindowRange(
  total: number,
  activeIndex: number,
  maximum: number,
): CompositeWindowRange {
  if (total <= maximum) return { start: 0, end: total };
  const focusIndex = activeIndex < 0 ? 0 : Math.min(activeIndex, total - 1);
  const start = Math.max(0, Math.min(focusIndex - Math.floor((maximum - 1) / 2), total - maximum));
  return { start, end: start + maximum };
}
