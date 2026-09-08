import type { UIKey } from "@sytui/jsx";

import {
  MAX_DATA_GRID_QUERY_ROWS,
  MAX_DATA_GRID_SOURCE_ROWS,
  type DataGridAsyncQueryReader,
  type DataGridQueryRequest,
  type DataGridQueryResult,
  type DataGridQueryFilterDescriptor,
  type DataGridQuerySortDescriptor,
  type DataGridSource,
  type DataGridSortDirection,
  normalizeDataGridQueryFilterDescriptors,
  normalizeDataGridQuerySortDescriptors,
} from "./data-grid-source.ts";
import type { DataGridRow } from "./data-grid-types.ts";
import { normalizeDataGridResult } from "./data-grid-resource-validation.ts";
import {
  isDataGridArray,
  readBoundedDataGridArrayLength,
  readBoundedDataGridProperties,
  readDataGridArrayElement,
  readDataGridProperty,
} from "./data-grid-boundary.ts";
import { normalizeDataGridIdentity, normalizeDataGridIdentifier } from "./data-grid-identity.ts";

const MAX_DATA_GRID_QUERY_LISTENERS = 4_096;
const MAX_DATA_GRID_QUERY_LENGTH = 4_096;
const MAX_DATA_GRID_QUERY_COLUMNS = 256;
const MAX_DATA_GRID_QUERY_PROPERTIES = 16;
const DEFAULT_DATA_GRID_QUERY_LIMIT = 16;

/** The caller-owned portion of a bounded query request. */
export interface DataGridQuery {
  readonly filterQuery?: string;
  readonly filterColumnIds?: readonly string[];
  readonly sortColumnId?: string;
  readonly sortDirection?: DataGridSortDirection | "asc" | "desc";
  /** All active filters, in application order; scalar fields remain aliases. */
  readonly filters?: readonly DataGridQueryFilterDescriptor[];
  /** All active sorts, with the first descriptor as the primary order. */
  readonly sorts?: readonly DataGridQuerySortDescriptor[];
  readonly offset?: number;
  readonly limit?: number;
  readonly activeId?: UIKey;
  /** Alias matching the DataGrid prop; snapshots publish the canonical activeId. */
  readonly activeRowId?: UIKey;
  readonly selectedId?: UIKey;
}

interface NormalizedDataGridQuery extends Omit<
  DataGridQuery,
  "sortDirection" | "offset" | "limit"
> {
  readonly sortDirection?: DataGridSortDirection;
  readonly offset: number;
  readonly limit: number;
}

/** Alias for callers that name the resource input explicitly. */
export type DataGridQueryInput = DataGridQuery;

export interface DataGridQueryDiagnostics {
  readonly generation: bigint;
  readonly requestGeneration: bigint;
  readonly requestCount: number;
  readonly discardCount: number;
  readonly discardedCount: number;
}

interface DataGridQuerySnapshotBase extends DataGridQueryDiagnostics {
  readonly revision: bigint;
  readonly diagnostics: DataGridQueryDiagnostics;
  readonly query?: DataGridQuery;
  /** Alias for consumers that call the input a request. */
  readonly request?: DataGridQuery;
  /** Query whose page, selection, and focus are retained while a request runs. */
  readonly retainedQuery?: DataGridQuery;
  readonly result: DataGridQueryResult;
  readonly rows: readonly DataGridRow[];
  readonly totalCount: number;
  readonly start: number;
  readonly activeIndex?: number;
  readonly truncated?: boolean;
}

export interface DataGridQueryIdleSnapshot extends DataGridQuerySnapshotBase {
  readonly kind: "idle";
  readonly status: "idle";
}

export interface DataGridQueryLoadingSnapshot extends DataGridQuerySnapshotBase {
  readonly kind: "loading";
  readonly status: "loading";
  readonly query: DataGridQuery;
  readonly request: DataGridQuery;
}

export interface DataGridQueryReadySnapshot extends DataGridQuerySnapshotBase {
  readonly kind: "ready";
  readonly status: "ready";
  readonly query: DataGridQuery;
  readonly request: DataGridQuery;
}

export interface DataGridQueryErrorSnapshot extends DataGridQuerySnapshotBase {
  readonly kind: "error";
  readonly status: "error";
  readonly query: DataGridQuery;
  readonly request: DataGridQuery;
  readonly error: string;
}

/** Immutable state published by a retained query resource. */
export type DataGridQuerySnapshot =
  | DataGridQueryIdleSnapshot
  | DataGridQueryLoadingSnapshot
  | DataGridQueryReadySnapshot
  | DataGridQueryErrorSnapshot;

export interface DataGridQueryResourceOptions {
  /** Async or synchronous source-owned query callback. */
  readonly reader?: DataGridAsyncQueryReader;
  /** Alias for reader, useful when adapting an existing query service. */
  readonly query?: DataGridAsyncQueryReader;
  /** Adapt an existing synchronous source without rebuilding its cache. */
  readonly source?: DataGridSource;
  /** Default bounded page size when request(query) omits limit. */
  readonly limit?: number;
  /** Alias for the default page size. */
  readonly maxMaterializedRows?: number;
  readonly initialQuery?: DataGridQuery;
  readonly onDispose?: () => void;
}

export type DataGridQueryResourceListener = (snapshot: DataGridQuerySnapshot) => void;

/**
 * Retains one bounded query page while owning request cancellation and
 * latest-only publication. A source that ignores AbortSignal cannot publish a
 * result after a newer request or disposal.
 */
export class DataGridQueryResource {
  readonly #reader: DataGridAsyncQueryReader;
  readonly #source: DataGridSource | undefined;
  readonly #defaultLimit: number;
  readonly #onDispose: (() => void) | undefined;
  #snapshot: DataGridQuerySnapshot;
  #listeners: DataGridQueryResourceListener[] = [];
  #abortController: AbortController | undefined;
  #activeGeneration: bigint | undefined;
  #generation = 0n;
  #requestCount = 0;
  #discardCount = 0;
  #disposed = false;
  #lastQuery: NormalizedDataGridQuery | undefined;
  #hasRetainedResult = false;
  #listenerFailure: unknown;

  constructor(options: DataGridQueryResourceOptions) {
    const readers: DataGridAsyncQueryReader[] = [];
    for (const reader of [options.reader, options.query]) {
      if (reader === undefined) continue;
      if (typeof reader !== "function") {
        throw new TypeError("a DataGrid query resource reader must be a function");
      }
      readers.push(reader);
    }
    if (
      readers.length > 1 ||
      (readers.length === 0 && options.source === undefined) ||
      (readers.length > 0 && options.source !== undefined)
    ) {
      throw new TypeError("a DataGrid query resource requires exactly one reader or source");
    }
    const source = options.source;
    if (source !== undefined && typeof source.query !== "function") {
      throw new TypeError("a DataGrid query resource source must provide query");
    }
    const reader =
      readers[0] ??
      (source === undefined
        ? undefined
        : (request: DataGridQueryRequest): DataGridQueryResult => source.query(request));
    if (reader === undefined) {
      throw new TypeError("a DataGrid query resource requires a query reader");
    }
    this.#reader = reader;
    this.#source = source;
    this.#defaultLimit = boundedLimit(
      options.limit ?? options.maxMaterializedRows ?? DEFAULT_DATA_GRID_QUERY_LIMIT,
    );
    this.#lastQuery =
      options.initialQuery === undefined
        ? undefined
        : normalizeQuery(options.initialQuery, this.#defaultLimit);
    if (options.onDispose !== undefined && typeof options.onDispose !== "function") {
      throw new TypeError("a DataGrid query resource onDispose must be a function");
    }
    this.#onDispose = options.onDispose;
    this.#snapshot = idleSnapshot(this.diagnostics, this.#lastQuery);
  }

  get snapshot(): DataGridQuerySnapshot {
    return this.#snapshot;
  }

  get diagnostics(): DataGridQueryDiagnostics {
    return diagnostics(this.#generation, this.#requestCount, this.#discardCount);
  }

  get generation(): bigint {
    return this.#generation;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get listenerFailure(): unknown {
    return this.#listenerFailure;
  }

  subscribe(listener: DataGridQueryResourceListener): () => void {
    if (typeof listener !== "function") {
      throw new TypeError("a DataGrid query resource listener must be a function");
    }
    if (this.#disposed) return () => undefined;
    if (this.#listeners.length >= MAX_DATA_GRID_QUERY_LISTENERS) {
      throw new RangeError(
        `at most ${MAX_DATA_GRID_QUERY_LISTENERS} query listeners are supported`,
      );
    }
    this.#listeners.push(listener);
    let subscribed = true;
    return (): void => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.#listeners.indexOf(listener);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  /** Start a query and publish loading before invoking the reader. */
  request(query: DataGridQuery = {}): Promise<DataGridQuerySnapshot> {
    if (this.#disposed) return Promise.resolve(this.#snapshot);
    let normalized: NormalizedDataGridQuery;
    try {
      normalized = normalizeQuery(query, this.#defaultLimit);
    } catch (cause: unknown) {
      return Promise.resolve(this.publishRequestError(query, cause));
    }

    this.#abortController?.abort();
    const abortController = new AbortController();
    const generation = this.#generation + 1n;
    this.#generation = generation;
    this.#requestCount += 1;
    this.#activeGeneration = generation;
    this.#abortController = abortController;
    this.#lastQuery = normalized;
    this.publish(
      loadingSnapshot(this.#snapshot, normalized, this.diagnostics, this.retainedResult()),
    );
    if (
      this.#disposed ||
      this.#activeGeneration !== generation ||
      this.#abortController !== abortController
    ) {
      return Promise.resolve(this.#snapshot);
    }

    const request: DataGridQueryRequest = Object.freeze({
      ...normalized,
      signal: abortController.signal,
      generation,
    });
    try {
      const result = this.#reader(request);
      if (isPromiseLike(result)) {
        return Promise.resolve(result).then(
          (value) => this.resolve(generation, abortController, value),
          (cause: unknown) => this.reject(generation, abortController, cause),
        );
      }
      return Promise.resolve(this.resolve(generation, abortController, result));
    } catch (cause: unknown) {
      return Promise.resolve(this.reject(generation, abortController, cause));
    }
  }

  /** Retry the last request, retaining its page and focus while it runs. */
  retry(): Promise<DataGridQuerySnapshot> {
    return this.#lastQuery === undefined
      ? Promise.resolve(this.#snapshot)
      : this.request(this.#lastQuery);
  }

  /** Cancel work without throwing away the retained page or query. */
  cancel(): DataGridQuerySnapshot {
    if (this.#disposed || this.#activeGeneration === undefined) return this.#snapshot;
    this.#abortController?.abort();
    this.#abortController = undefined;
    this.#activeGeneration = undefined;
    this.#generation += 1n;
    const result = this.retainedResult();
    const retained = retainedQuery(this.#snapshot);
    if (retained !== undefined) this.#lastQuery = normalizeQuery(retained, this.#defaultLimit);
    const next = this.#hasRetainedResult
      ? readySnapshot(this.#snapshot, this.#lastQuery ?? {}, this.diagnostics, result)
      : idleSnapshot(this.diagnostics, this.#lastQuery, this.#snapshot.revision + 1n);
    this.publish(next);
    return this.#snapshot;
  }

  /** Abort work and prevent all later completions from publishing. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#abortController?.abort();
    this.#abortController = undefined;
    this.#activeGeneration = undefined;
    this.#generation += 1n;
    this.#listeners = [];
    this.#snapshot = withDiagnostics(this.#snapshot, this.diagnostics);
    const failures: unknown[] = [];
    try {
      this.#source?.dispose();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    try {
      this.#onDispose?.();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    if (failures.length === 1) {
      const [failure] = failures;
      if (failure instanceof Error) throw failure;
      throw new Error("data grid query resource cleanup failed", { cause: failure });
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, "data grid query resource cleanup failed");
    }
  }

  private resolve(
    generation: bigint,
    abortController: AbortController,
    value: unknown,
  ): DataGridQuerySnapshot {
    if (!this.isCurrent(generation, abortController)) return this.discardedCompletion();
    try {
      const result = normalizeDataGridResult(value, this.requestFor(generation));
      this.#hasRetainedResult = true;
      this.#activeGeneration = undefined;
      this.#abortController = undefined;
      this.publish(readySnapshot(this.#snapshot, this.#lastQuery ?? {}, this.diagnostics, result));
    } catch (cause: unknown) {
      return this.reject(generation, abortController, cause);
    }
    return this.#snapshot;
  }

  private reject(
    generation: bigint,
    abortController: AbortController,
    cause: unknown,
  ): DataGridQuerySnapshot {
    if (!this.isCurrent(generation, abortController)) return this.discardedCompletion();
    this.#activeGeneration = undefined;
    this.#abortController = undefined;
    this.publish(errorSnapshot(this.#snapshot, this.#lastQuery ?? {}, this.diagnostics, cause));
    return this.#snapshot;
  }

  private publishRequestError(query: DataGridQuery, cause: unknown): DataGridQuerySnapshot {
    if (this.#disposed) return this.#snapshot;
    this.#abortController?.abort();
    this.#abortController = undefined;
    this.#activeGeneration = undefined;
    const normalized = Object.freeze({ offset: 0, limit: this.#defaultLimit });
    this.#lastQuery = normalized;
    this.#generation += 1n;
    this.#requestCount += 1;
    this.publish(errorSnapshot(this.#snapshot, normalized, this.diagnostics, cause));
    return this.#snapshot;
  }

  private requestFor(generation: bigint): DataGridQueryRequest {
    const query = this.#lastQuery;
    return Object.freeze({
      ...query,
      offset: query?.offset ?? 0,
      limit: query?.limit ?? this.#defaultLimit,
      signal: this.#abortController?.signal ?? new AbortController().signal,
      generation,
    });
  }

  private retainedResult(): DataGridQueryResult {
    return this.#snapshot.result;
  }

  private isCurrent(generation: bigint, abortController: AbortController): boolean {
    if (this.#disposed) return false;
    return (
      generation === this.#activeGeneration &&
      this.#abortController === abortController &&
      !abortController.signal.aborted
    );
  }

  private discardedCompletion(): DataGridQuerySnapshot {
    this.#discardCount += 1;
    // A stale completion changes diagnostics, not visible query state. Keep it
    // out of the subscription stream so consumers never re-render stale data.
    this.#snapshot = withDiagnostics(this.#snapshot, this.diagnostics);
    return this.#snapshot;
  }

  private publish(snapshot: DataGridQuerySnapshot): void {
    this.#snapshot = snapshot;
    const listeners = this.#listeners.slice();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch (cause: unknown) {
        this.#listenerFailure ??= cause;
        const index = this.#listeners.indexOf(listener);
        if (index >= 0) this.#listeners.splice(index, 1);
      }
    }
  }
}

/** Factory form for applications that prefer functions over constructors. */
export function createDataGridQueryResource(
  options: DataGridQueryResourceOptions,
): DataGridQueryResource {
  return new DataGridQueryResource(options);
}

export const createDataGridAsyncQueryResource = createDataGridQueryResource;
export const createAsyncDataGridQueryResource = createDataGridQueryResource;
export type DataGridAsyncQueryResource = DataGridQueryResource;

function idleSnapshot(
  diagnosticsValue: DataGridQueryDiagnostics,
  query: DataGridQuery | undefined,
  revision = 0n,
): DataGridQueryIdleSnapshot {
  const result = emptyResult();
  return Object.freeze({
    kind: "idle" as const,
    status: "idle" as const,
    revision,
    ...diagnosticsValue,
    diagnostics: diagnosticsValue,
    ...(query === undefined ? {} : { query, request: query }),
    result,
    rows: result.rows,
    totalCount: result.totalCount,
    start: result.start,
  });
}

function loadingSnapshot(
  previous: DataGridQuerySnapshot,
  query: DataGridQuery,
  diagnosticsValue: DataGridQueryDiagnostics,
  result: DataGridQueryResult,
): DataGridQueryLoadingSnapshot {
  return Object.freeze({
    kind: "loading" as const,
    status: "loading" as const,
    revision: previous.revision + 1n,
    ...diagnosticsValue,
    diagnostics: diagnosticsValue,
    query,
    request: query,
    ...(retainedQuery(previous) === undefined ? {} : { retainedQuery: retainedQuery(previous) }),
    result,
    rows: result.rows,
    totalCount: result.totalCount,
    start: result.start,
    ...(result.activeIndex === undefined ? {} : { activeIndex: result.activeIndex }),
    ...(result.truncated === true ? { truncated: true as const } : {}),
  });
}

function readySnapshot(
  previous: DataGridQuerySnapshot,
  query: DataGridQuery,
  diagnosticsValue: DataGridQueryDiagnostics,
  result: DataGridQueryResult,
  retained?: DataGridQuery,
): DataGridQueryReadySnapshot {
  return Object.freeze({
    kind: "ready" as const,
    status: "ready" as const,
    revision: previous.revision + 1n,
    ...diagnosticsValue,
    diagnostics: diagnosticsValue,
    query,
    request: query,
    ...(retained === undefined ? {} : { retainedQuery: retained }),
    result,
    rows: result.rows,
    totalCount: result.totalCount,
    start: result.start,
    ...(result.activeIndex === undefined ? {} : { activeIndex: result.activeIndex }),
    ...(result.truncated === true ? { truncated: true as const } : {}),
  });
}

function errorSnapshot(
  previous: DataGridQuerySnapshot,
  query: DataGridQuery,
  diagnosticsValue: DataGridQueryDiagnostics,
  cause: unknown,
): DataGridQueryErrorSnapshot {
  const result = previous.result;
  return Object.freeze({
    kind: "error" as const,
    status: "error" as const,
    revision: previous.revision + 1n,
    ...diagnosticsValue,
    diagnostics: diagnosticsValue,
    query,
    request: query,
    ...(retainedQuery(previous) === undefined ? {} : { retainedQuery: retainedQuery(previous) }),
    result,
    rows: result.rows,
    totalCount: result.totalCount,
    start: result.start,
    ...(result.activeIndex === undefined ? {} : { activeIndex: result.activeIndex }),
    ...(result.truncated === true ? { truncated: true as const } : {}),
    error: describeQueryError(cause),
  });
}

function retainedQuery(snapshot: DataGridQuerySnapshot): DataGridQuery | undefined {
  return snapshot.retainedQuery ?? snapshot.query;
}

function withDiagnostics(
  snapshot: DataGridQuerySnapshot,
  diagnosticsValue: DataGridQueryDiagnostics,
): DataGridQuerySnapshot {
  return Object.freeze({
    ...snapshot,
    ...diagnosticsValue,
    diagnostics: diagnosticsValue,
  });
}

function diagnostics(
  generation: bigint,
  requestCount: number,
  discardCount: number,
): DataGridQueryDiagnostics {
  return Object.freeze({
    generation,
    requestGeneration: generation,
    requestCount,
    discardCount,
    discardedCount: discardCount,
  });
}

function normalizeQuery(query: DataGridQuery, defaultLimit: number): NormalizedDataGridQuery {
  if (typeof query !== "object" || query === null || Array.isArray(query)) {
    throw new TypeError("DataGrid query must be a record");
  }
  const properties = readBoundedDataGridProperties(
    query,
    "DataGrid query",
    MAX_DATA_GRID_QUERY_PROPERTIES,
  );
  const filterQuery = normalizeFilterQuery(readDataGridProperty(properties, "filterQuery"));
  const filterColumnIds = normalizeColumnIds(readDataGridProperty(properties, "filterColumnIds"));
  const filters = normalizeDataGridQueryFilterDescriptors(
    readDataGridProperty(properties, "filters"),
  );
  const sortDirection = normalizeSortDirection(readDataGridProperty(properties, "sortDirection"));
  const offset = boundedOffset(readDataGridProperty(properties, "offset"));
  const rawLimit = readDataGridProperty(properties, "limit");
  const limit = boundedLimit(rawLimit === undefined ? defaultLimit : rawLimit);
  const sortColumnId = normalizeIdentifier(
    readDataGridProperty(properties, "sortColumnId"),
    "sortColumnId",
  );
  const sorts = normalizeDataGridQuerySortDescriptors(readDataGridProperty(properties, "sorts"));
  const activeId = normalizeIdentity(readDataGridProperty(properties, "activeId"), "activeId");
  const activeRowId = normalizeIdentity(
    readDataGridProperty(properties, "activeRowId"),
    "activeRowId",
  );
  const selectedId = normalizeIdentity(
    readDataGridProperty(properties, "selectedId"),
    "selectedId",
  );
  return Object.freeze({
    ...(filterQuery === undefined ? {} : { filterQuery }),
    ...(filterColumnIds === undefined ? {} : { filterColumnIds }),
    ...(filters === undefined ? {} : { filters }),
    ...(sortColumnId === undefined ? {} : { sortColumnId }),
    ...(sortDirection === undefined ? {} : { sortDirection }),
    ...(sorts === undefined ? {} : { sorts }),
    offset,
    limit,
    ...(activeId === undefined && activeRowId === undefined
      ? {}
      : { activeId: activeId ?? activeRowId }),
    ...(selectedId === undefined ? {} : { selectedId }),
  });
}

function normalizeFilterQuery(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError("DataGrid query filterQuery must be text");
  const bounded = value.slice(0, MAX_DATA_GRID_QUERY_LENGTH);
  const normalized = bounded.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return undefined;
  return Array.from(normalized).slice(0, MAX_DATA_GRID_QUERY_LENGTH).join("");
}

function normalizeColumnIds(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!isDataGridArray(value)) {
    throw new TypeError("DataGrid query filterColumnIds must be an array");
  }
  const normalized: string[] = [];
  const length = readBoundedDataGridArrayLength(
    value,
    "DataGrid query filterColumnIds",
    MAX_DATA_GRID_QUERY_COLUMNS,
  );
  const count = Math.min(length, MAX_DATA_GRID_QUERY_COLUMNS);
  for (let index = 0; index < count; index += 1) {
    const column = normalizeIdentifier(
      readDataGridArrayElement(value, index, "DataGrid query filterColumnIds"),
      `filterColumnIds[${String(index)}]`,
    );
    if (column === undefined) {
      throw new TypeError("DataGrid query filterColumnIds must contain text");
    }
    normalized.push(column);
  }
  return Object.freeze(normalized);
}

function normalizeIdentifier(value: unknown, field: string): string | undefined {
  return normalizeDataGridIdentifier(value, `DataGrid query ${field}`);
}

function normalizeIdentity(value: unknown, field: string): UIKey | undefined {
  return normalizeDataGridIdentity(value, `DataGrid query ${field}`);
}

function normalizeSortDirection(value: unknown): DataGridSortDirection | undefined {
  switch (value) {
    case "ascending":
    case "asc":
      return "ascending";
    case "descending":
    case "desc":
      return "descending";
    case undefined:
      return undefined;
    default:
      throw new TypeError("DataGrid query sortDirection is invalid");
  }
}

function boundedLimit(value: unknown): number {
  return isBoundedInteger(value, 1, MAX_DATA_GRID_QUERY_ROWS)
    ? value
    : typeof value === "number" && Number.isFinite(value)
      ? Math.max(1, Math.min(MAX_DATA_GRID_QUERY_ROWS, Math.trunc(value)))
      : DEFAULT_DATA_GRID_QUERY_LIMIT;
}

function boundedOffset(value: unknown): number {
  return value !== undefined && isBoundedInteger(value, 0, MAX_DATA_GRID_SOURCE_ROWS) ? value : 0;
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function emptyResult(): DataGridQueryResult {
  return Object.freeze({ totalCount: 0, start: 0, rows: Object.freeze([]) });
}

function describeQueryError(_cause: unknown): string {
  return "query unavailable";
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}
