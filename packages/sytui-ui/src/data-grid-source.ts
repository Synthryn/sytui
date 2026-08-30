import type { UIKey } from "@sytui/jsx";

import type { DataGridRow } from "./data-grid-types.ts";
import { normalizeDataGridResult } from "./data-grid-resource-validation.ts";
import { normalizeDataGridIdentity, normalizeDataGridIdentifier } from "./data-grid-identity.ts";
import {
  readDataGridArrayElement,
  readBoundedDataGridArrayLength,
  readBoundedDataGridProperties,
  readDataGridProperty,
  isDataGridArray,
} from "./data-grid-boundary.ts";

/** Upper bound for a logical source before it is rejected at the UI boundary. */
export const MAX_DATA_GRID_SOURCE_ROWS = 1_000_000;
/** A query may never hand the scene more rows than the grid can materialize. */
export const MAX_DATA_GRID_QUERY_ROWS = 512;

const MAX_DATA_GRID_QUERY_LENGTH = 4_096;
const MAX_DATA_GRID_QUERY_COLUMNS = 256;

export type DataGridSortDirection = "ascending" | "descending";

/**
 * A bounded query request supplied to a source-owned index.
 *
 * Filtering, ordering, and identity lookup belong to the source.  The grid
 * only asks for the window that can be lowered into the current scene.
 */
export interface DataGridQueryRequest {
  readonly filterQuery?: string;
  readonly filterColumnIds?: readonly string[];
  readonly sortColumnId?: string;
  readonly sortDirection?: DataGridSortDirection;
  readonly offset: number;
  readonly limit: number;
  readonly activeId?: UIKey;
  readonly activeRowId?: UIKey;
  readonly selectedId?: UIKey;
  readonly signal: AbortSignal;
  /** Resource-owned request generation used for latest-only publication. */
  readonly generation?: bigint;
}

/** The bounded result of a source-owned query. */
export interface DataGridQueryResult {
  /** Total rows after the source applied its query. */
  readonly totalCount: number;
  /** Logical index of the first row in `rows`. */
  readonly start: number;
  /** Rows must be contiguous and are capped to the request limit. */
  readonly rows: readonly DataGridRow[];
  /** Absolute logical index of the active row when it is in this window. */
  readonly activeIndex?: number;
  /** True when the source deliberately returned a partial result. */
  readonly truncated?: boolean;
}

/** The synchronous reader retained by the original DataGrid source contract. */
export type DataGridQueryReader = (request: DataGridQueryRequest) => DataGridQueryResult;

export type DataGridSyncQueryReader = DataGridQueryReader;

/** A query may stay synchronous or cross an async database/worker boundary. */
export type DataGridAsyncQueryReader = (
  request: DataGridQueryRequest,
) => DataGridQueryResult | PromiseLike<DataGridQueryResult>;

export interface DataGridSource {
  readonly count: number;
  readonly query: DataGridSyncQueryReader;
  readonly disposed: boolean;
  /** Abort an in-flight source query and release source-owned resources. */
  dispose(): void;
}

/** Alias matching the VirtualListDataSource naming used by the core API. */
export type DataGridDataSource = DataGridSource;

export interface DataGridSourceOptions {
  readonly count: number;
  /** Source-owned filtering and sorting. Required for query-aware grids. */
  readonly query?: DataGridSyncQueryReader;
  /** Indexed row access used when no query provider is needed. */
  readonly getRow?: (index: number, signal: AbortSignal) => DataGridRow;
  readonly read?: (index: number, signal: AbortSignal) => DataGridRow;
  /** Optional indexed identity lookup used to reveal an active row. */
  readonly findIndex?: (id: UIKey, signal: AbortSignal) => number | undefined;
  readonly onDispose?: () => void;
}

export type DataGridDataSourceOptions = DataGridSourceOptions;

/**
 * Adapt an indexed source or source-owned query to the public DataGrid seam.
 *
 * The adapter never enumerates a source to discover its count.  An indexed
 * source reads at most the requested window; query-aware callers should pass
 * `query`, which can use a database/index without exposing all rows to the
 * renderer.  Calling `dispose` aborts the current request and makes later
 * requests return an empty, disposed result.
 */
export function createDataGridSource(options: DataGridSourceOptions): DataGridSource {
  validateCount(options.count);
  const reader = options.getRow ?? options.read;
  if (options.query === undefined && reader === undefined) {
    throw new TypeError("a DataGrid source requires query, getRow, or read");
  }

  let disposed = false;
  let activeRequest: AbortController | undefined;
  const source: DataGridSource = {
    count: options.count,
    get disposed(): boolean {
      return disposed;
    },
    query(request: DataGridQueryRequest): DataGridQueryResult {
      const normalized = normalizeRequest(request, options.count);
      if (disposed) return emptyQueryResult();
      activeRequest?.abort();
      const requestController = new AbortController();
      activeRequest = requestController;
      const signal = mergeSignals(request.signal, requestController.signal);
      if (options.query !== undefined) {
        return normalizeQueryResult(options.query({ ...normalized, signal }), normalized);
      }
      if (reader === undefined) return emptyQueryResult();
      return normalizeQueryResult(
        readIndexedWindow(reader, options.findIndex, { ...normalized, signal }, options.count),
        normalized,
      );
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      activeRequest?.abort();
      activeRequest = undefined;
      options.onDispose?.();
    },
  };
  return source;
}

export const createDataGridDataSource = createDataGridSource;

export function queryDataGridSource(
  source: DataGridSource,
  options: Omit<DataGridQueryRequest, "offset" | "signal" | "limit"> & {
    readonly offset?: number;
    readonly limit: number;
  },
): DataGridQueryResult {
  const requestController = new AbortController();
  if (options === null || typeof options !== "object" || isDataGridArray(options)) {
    throw new TypeError("DataGrid query options must be a record");
  }
  const properties = readBoundedDataGridProperties(options, "DataGrid query options", 16);
  const request = normalizeRequest(
    {
      filterQuery: readDataGridProperty(properties, "filterQuery"),
      filterColumnIds: readDataGridProperty(properties, "filterColumnIds"),
      sortColumnId: readDataGridProperty(properties, "sortColumnId"),
      sortDirection: readDataGridProperty(properties, "sortDirection"),
      offset: readDataGridProperty(properties, "offset"),
      limit: readDataGridProperty(properties, "limit"),
      activeId: readDataGridProperty(properties, "activeId"),
      activeRowId: readDataGridProperty(properties, "activeRowId"),
      selectedId: readDataGridProperty(properties, "selectedId"),
      signal: requestController.signal,
      generation: readDataGridProperty(properties, "generation"),
    },
    source.count,
  );
  const result = source.query(request);
  return normalizeQueryResult(result, request);
}

function readIndexedWindow(
  reader: (index: number, signal: AbortSignal) => DataGridRow,
  findIndex: DataGridSourceOptions["findIndex"],
  request: DataGridQueryRequest,
  count: number,
): DataGridQueryResult {
  const activeIndex = findActiveIndex(findIndex, request, count);
  const start =
    activeIndex === undefined ? request.offset : boundedWindowStart(activeIndex, request, count);
  const rows: DataGridRow[] = [];
  for (let index = start; index < Math.min(count, start + request.limit); index += 1) {
    if (request.signal.aborted) break;
    rows.push(reader(index, request.signal));
  }
  return Object.freeze({
    totalCount: count,
    start,
    rows: Object.freeze(rows),
    ...(activeIndex === undefined ? {} : { activeIndex }),
  });
}

function findActiveIndex(
  findIndex: DataGridSourceOptions["findIndex"],
  request: DataGridQueryRequest,
  count: number,
): number | undefined {
  const id = request.activeId ?? request.activeRowId;
  if (findIndex === undefined || id === undefined) return undefined;
  const index = findIndex(id, request.signal);
  return index === undefined || !Number.isSafeInteger(index) || index < 0 || index >= count
    ? undefined
    : index;
}

function boundedWindowStart(index: number, request: DataGridQueryRequest, count: number): number {
  const maxStart = Math.max(0, count - request.limit);
  return Math.max(0, Math.min(index - Math.floor(request.limit / 2), maxStart));
}

function normalizeRequest(request: unknown, count: number): DataGridQueryRequest {
  if (typeof request !== "object" || request === null || isDataGridArray(request)) {
    throw new TypeError("DataGrid query request must be a record");
  }
  const properties = readBoundedDataGridProperties(request, "DataGrid query request", 16);
  const rawLimit = readDataGridProperty(properties, "limit");
  const rawOffset = readDataGridProperty(properties, "offset");
  const limit = isSafeInteger(rawLimit)
    ? Math.max(1, Math.min(MAX_DATA_GRID_QUERY_ROWS, rawLimit))
    : MAX_DATA_GRID_QUERY_ROWS;
  const offset = isSafeInteger(rawOffset)
    ? Math.max(0, Math.min(Math.max(0, count - limit), rawOffset))
    : 0;
  const activeId = normalizeDataGridIdentity(
    readDataGridProperty(properties, "activeId"),
    "DataGrid query activeId",
  );
  const activeRowId = normalizeDataGridIdentity(
    readDataGridProperty(properties, "activeRowId"),
    "DataGrid query activeRowId",
  );
  const selectedId = normalizeDataGridIdentity(
    readDataGridProperty(properties, "selectedId"),
    "DataGrid query selectedId",
  );
  const filterQuery = normalizeFilterQuery(readDataGridProperty(properties, "filterQuery"));
  const filterColumnIds = normalizeRequestColumnIds(
    readDataGridProperty(properties, "filterColumnIds"),
  );
  const sortColumnId = normalizeDataGridIdentifier(
    readDataGridProperty(properties, "sortColumnId"),
    "DataGrid query sortColumnId",
  );
  const sortDirection = readDataGridProperty(properties, "sortDirection");
  if (
    sortDirection !== undefined &&
    sortDirection !== "ascending" &&
    sortDirection !== "descending"
  ) {
    throw new TypeError("DataGrid query sortDirection is invalid");
  }
  const signal = readDataGridProperty(properties, "signal");
  if (!(signal instanceof AbortSignal)) {
    throw new TypeError("DataGrid query signal must be an AbortSignal");
  }
  const generation = readDataGridProperty(properties, "generation");
  if (generation !== undefined && typeof generation !== "bigint") {
    throw new TypeError("DataGrid query generation must be a bigint");
  }
  return Object.freeze({
    ...(filterQuery === undefined ? {} : { filterQuery }),
    ...(filterColumnIds === undefined ? {} : { filterColumnIds }),
    ...(sortColumnId === undefined ? {} : { sortColumnId }),
    ...(sortDirection === undefined ? {} : { sortDirection }),
    offset,
    limit,
    signal,
    ...(generation === undefined ? {} : { generation }),
    ...(activeId === undefined ? {} : { activeId }),
    ...(activeRowId === undefined ? {} : { activeRowId }),
    ...(selectedId === undefined ? {} : { selectedId }),
  });
}

function normalizeFilterQuery(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError("DataGrid query filterQuery must be text");
  const bounded = value.slice(0, MAX_DATA_GRID_QUERY_LENGTH);
  const normalized = bounded.replace(/[\r\n]+/gu, " ").trim();
  return normalized.length === 0
    ? undefined
    : Array.from(normalized).slice(0, MAX_DATA_GRID_QUERY_LENGTH).join("");
}

function normalizeRequestColumnIds(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!isDataGridArray(value)) {
    throw new TypeError("DataGrid query filterColumnIds must be an array");
  }
  const length = readBoundedDataGridArrayLength(
    value,
    "DataGrid query filterColumnIds",
    MAX_DATA_GRID_QUERY_COLUMNS,
  );
  const columns: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const column = readDataGridArrayElement(value, index, "DataGrid query filterColumnIds");
    const normalized = normalizeDataGridIdentifier(
      column,
      `DataGrid query filterColumnIds[${String(index)}]`,
    );
    if (normalized === undefined) {
      throw new TypeError(`DataGrid query filterColumnIds[${String(index)}] must be text`);
    }
    columns.push(normalized);
  }
  return Object.freeze(columns);
}

function normalizeQueryResult(
  result: DataGridQueryResult,
  request: DataGridQueryRequest,
): DataGridQueryResult {
  return normalizeDataGridResult(result, request);
}

function mergeSignals(left: AbortSignal, right: AbortSignal): AbortSignal {
  if (left.aborted) return left;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([left, right]);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  left.addEventListener("abort", abort, { once: true });
  right.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

function emptyQueryResult(): DataGridQueryResult {
  return Object.freeze({ totalCount: 0, start: 0, rows: Object.freeze([]) });
}

function validateCount(count: unknown): asserts count is number {
  if (!isSafeInteger(count) || count < 0 || count > MAX_DATA_GRID_SOURCE_ROWS) {
    throw new RangeError(
      `DataGrid source count must be between 0 and ${MAX_DATA_GRID_SOURCE_ROWS}`,
    );
  }
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}
