import {
  MAX_DATA_GRID_QUERY_ROWS,
  MAX_DATA_GRID_SOURCE_ROWS,
  type DataGridQueryRequest,
  type DataGridQueryResult,
} from "./data-grid-source.ts";
import {
  isDataGridArray,
  readBoundedDataGridArrayLength,
  readBoundedDataGridProperties,
  readDataGridArrayElement,
  readDataGridProperty,
} from "./data-grid-boundary.ts";
import {
  MAX_DATA_GRID_RESULT_PROPERTIES,
  isBoundedInteger,
  isRecord,
  withSnapshotObject,
} from "./data-grid-resource-validation-bounds.ts";
import { normalizeBoundaryFailure } from "./data-grid-resource-validation-errors.ts";
import { normalizeRow } from "./data-grid-resource-validation-model.ts";
import type { DataGridRow } from "./data-grid-types.ts";

export function normalizeDataGridResult(
  value: unknown,
  request: DataGridQueryRequest,
): DataGridQueryResult {
  try {
    const requestWindow = normalizeRequestWindow(request);
    if (!isRecord(value)) {
      throw new TypeError("DataGrid query must return a bounded result");
    }
    const properties = readBoundedDataGridProperties(
      value,
      "DataGrid query result",
      MAX_DATA_GRID_RESULT_PROPERTIES,
    );
    const totalCount = readDataGridProperty(properties, "totalCount");
    if (!isBoundedInteger(totalCount, 0, MAX_DATA_GRID_SOURCE_ROWS)) {
      throw new RangeError("DataGrid query totalCount is out of bounds");
    }
    const sourceRows = readDataGridProperty(properties, "rows");
    if (!isDataGridArray(sourceRows)) {
      throw new TypeError("DataGrid query result rows must be an array");
    }
    const rowCount = readBoundedDataGridArrayLength(sourceRows, "rows", MAX_DATA_GRID_SOURCE_ROWS);
    const seen = new WeakSet<object>();
    const rows = withSnapshotObject(sourceRows, seen, "rows", () => {
      const count = Math.min(requestWindow.limit, totalCount, rowCount);
      const normalized: DataGridRow[] = [];
      for (let index = 0; index < count; index += 1) {
        normalized.push(
          normalizeRow(
            readDataGridArrayElement(sourceRows, index, "rows"),
            `rows[${String(index)}]`,
            seen,
          ),
        );
      }
      return Object.freeze(normalized);
    });
    const maxStart = Math.max(
      0,
      totalCount - (rows.length === 0 ? requestWindow.limit : rows.length),
    );
    const sourceStart = readDataGridProperty(properties, "start");
    const start = isBoundedInteger(sourceStart, 0, MAX_DATA_GRID_SOURCE_ROWS)
      ? Math.min(maxStart, sourceStart)
      : Math.min(maxStart, requestWindow.offset);
    const end = start + rows.length;
    const activeIndex = readDataGridProperty(properties, "activeIndex");
    const boundedActiveIndex =
      isBoundedInteger(activeIndex, start, Math.max(start, end - 1)) && activeIndex < end
        ? activeIndex
        : undefined;
    const truncated = readDataGridProperty(properties, "truncated") === true;
    return Object.freeze({
      totalCount,
      start,
      rows,
      ...(boundedActiveIndex === undefined ? {} : { activeIndex: boundedActiveIndex }),
      ...(truncated ? { truncated: true as const } : {}),
    });
  } catch (cause: unknown) {
    throw normalizeBoundaryFailure(cause);
  }
}

interface DataGridRequestWindow {
  readonly limit: number;
  readonly offset: number;
}

function normalizeRequestWindow(request: DataGridQueryRequest): DataGridRequestWindow {
  if (!isRecord(request)) throw new TypeError("DataGrid query request must be a record");
  const properties = readBoundedDataGridProperties(request, "DataGrid query request", 16);
  return {
    limit: boundedRequestLimit(readDataGridProperty(properties, "limit")),
    offset: boundedRequestOffset(readDataGridProperty(properties, "offset")),
  };
}

function boundedRequestLimit(value: unknown): number {
  if (isBoundedInteger(value, 1, MAX_DATA_GRID_QUERY_ROWS)) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(1, Math.min(MAX_DATA_GRID_QUERY_ROWS, Math.trunc(value)));
  }
  return MAX_DATA_GRID_QUERY_ROWS;
}

function boundedRequestOffset(value: unknown): number {
  return isBoundedInteger(value, 0, MAX_DATA_GRID_SOURCE_ROWS) ? value : 0;
}
