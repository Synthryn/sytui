import { describe, expect, it } from "vitest";

import {
  createDataGridQueryResource,
  DataGrid,
  type DataGridCell,
  type DataGridRichCell,
  type DataGridQueryResult,
  type DataGridQuery,
  type DataGridQueryRequest,
  type DataGridRow,
  type DataGridSource,
} from "../src/index.ts";

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  readonly reject: (cause: unknown) => void;
  readonly resolve: (value: Value) => void;
}

function deferred<Value>(): Deferred<Value> {
  let resolvePromise: ((value: Value) => void) | undefined;
  let rejectPromise: ((cause: unknown) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  if (resolvePromise === undefined || rejectPromise === undefined) {
    throw new Error("deferred promise was not initialized");
  }
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function row(index: number, disabled = false): DataGridRow {
  return {
    id: `row-${String(index)}`,
    cells: [String(index), disabled ? "disabled" : "ready"],
    ...(disabled ? { disabled: true } : {}),
  };
}

function result(
  start: number,
  rows: readonly DataGridRow[],
  totalCount = 100_000,
): DataGridQueryResult {
  return { totalCount, start, rows };
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("missing test value");
  return value;
}

function aggregateFailure(value: unknown): AggregateError {
  if (value instanceof AggregateError) return value;
  throw new Error("expected aggregate cleanup failure");
}

function firstCell(dataGridRow: DataGridRow | undefined): DataGridCell {
  if (dataGridRow === undefined) throw new Error("missing test row");
  if (isCellArray(dataGridRow.cells)) return dataGridRow.cells[0] ?? undefined;
  return dataGridRow.cells["0"] ?? undefined;
}

function isCellArray(value: DataGridRow["cells"]): value is readonly DataGridCell[] {
  return Array.isArray(value);
}

function oversizedPropertyMap(reads: { value: number }): Record<string, DataGridCell> {
  const map: Record<string, DataGridCell> = {};
  for (let index = 0; index <= 256; index += 1) {
    Object.defineProperty(map, `key-${String(index)}`, {
      configurable: true,
      enumerable: true,
      get(): string {
        reads.value += 1;
        return "value";
      },
    });
  }
  return map;
}

describe("DataGridQueryResource", () => {
  it("publishes bounded loading and ready snapshots with canonical request fields", async () => {
    const pending = deferred<DataGridQueryResult>();
    const requests: Array<{
      readonly offset: number;
      readonly limit: number;
      readonly activeId: string | number | bigint | undefined;
      readonly generation: bigint | undefined;
    }> = [];
    const resource = createDataGridQueryResource({
      reader: (request) => {
        requests.push({
          offset: request.offset,
          limit: request.limit,
          activeId: request.activeId,
          generation: request.generation,
        });
        return pending.promise;
      },
    });
    const snapshots = [] as Array<typeof resource.snapshot>;
    const unsubscribe = resource.subscribe((snapshot) => snapshots.push(snapshot));

    const completion = resource.request({
      offset: 50_000,
      limit: 2_000,
      activeId: "row-50000",
      filterQuery: "ready",
    });

    expect(resource.snapshot).toMatchObject({
      kind: "loading",
      status: "loading",
      generation: 1n,
      requestGeneration: 1n,
      request: {
        offset: 50_000,
        limit: 512,
        activeId: "row-50000",
        filterQuery: "ready",
      },
      rows: [],
    });
    expect(requests).toEqual([
      { offset: 50_000, limit: 512, activeId: "row-50000", generation: 1n },
    ]);

    pending.resolve(result(50_000, [row(50_000), row(50_001)]));
    await expect(completion).resolves.toMatchObject({
      kind: "ready",
      rows: [row(50_000), row(50_001)],
      totalCount: 100_000,
      start: 50_000,
    });
    expect(snapshots.map((snapshot) => snapshot.kind)).toEqual(["loading", "ready"]);
    unsubscribe();
  });

  it("retains all filter and sort descriptors in bounded query requests", async () => {
    const requests: DataGridQueryRequest[] = [];
    const resource = createDataGridQueryResource({
      reader: (request) => {
        requests.push(request);
        return result(0, [row(0)]);
      },
    });

    const snapshot = await resource.request({
      filters: [
        { query: "ready", columnIds: ["state"] },
        { query: "0", columnIds: ["value"] },
      ],
      sorts: [
        { columnId: "value", direction: "desc" },
        { columnId: "state", direction: "ascending" },
      ],
    });

    expect(snapshot.request).toMatchObject({
      filters: [
        { query: "ready", columnIds: ["state"] },
        { query: "0", columnIds: ["value"] },
      ],
      sorts: [
        { columnId: "value", direction: "descending" },
        { columnId: "state", direction: "ascending" },
      ],
    });
    expect(requests[0]?.filters).toEqual(snapshot.request?.filters);
    expect(requests[0]?.sorts).toEqual(snapshot.request?.sorts);
  });

  it("does not invoke a reader when a loading subscriber disposes the resource", async () => {
    let calls = 0;
    const resource = createDataGridQueryResource({
      reader: () => {
        calls += 1;
        return result(0, [row(0)]);
      },
    });
    resource.subscribe(() => resource.dispose());

    await expect(resource.request()).resolves.toMatchObject({ kind: "loading" });
    expect(calls).toBe(0);
    expect(resource.disposed).toBe(true);
  });

  it("runs caller cleanup when source cleanup throws and remains idempotent", () => {
    const sourceFailure = new Error("source cleanup failed");
    let sourceDisposals = 0;
    let callerDisposals = 0;
    const source: DataGridSource = {
      count: 0,
      disposed: false,
      query: () => result(0, []),
      dispose: () => {
        sourceDisposals += 1;
        throw sourceFailure;
      },
    };
    const resource = createDataGridQueryResource({
      source,
      onDispose: () => {
        callerDisposals += 1;
      },
    });

    expect(() => resource.dispose()).toThrow(sourceFailure);
    resource.dispose();
    expect(sourceDisposals).toBe(1);
    expect(callerDisposals).toBe(1);
    expect(resource.disposed).toBe(true);
  });

  it("aggregates independent source and caller cleanup failures", () => {
    const sourceFailure = new Error("source cleanup failed");
    const callerFailure = new Error("caller cleanup failed");
    const source: DataGridSource = {
      count: 0,
      disposed: false,
      query: () => result(0, []),
      dispose: () => {
        throw sourceFailure;
      },
    };
    const resource = createDataGridQueryResource({
      source,
      onDispose: () => {
        throw callerFailure;
      },
    });

    let failure: unknown;
    try {
      resource.dispose();
    } catch (cause: unknown) {
      failure = cause;
    }
    expect(aggregateFailure(failure).errors).toEqual([sourceFailure, callerFailure]);
  });

  it("aborts superseded requests and discards completions that ignore abort", async () => {
    const first = deferred<DataGridQueryResult>();
    const second = deferred<DataGridQueryResult>();
    const signals: AbortSignal[] = [];
    const responses = [first.promise, second.promise];
    const resource = createDataGridQueryResource({
      reader: (request) => {
        signals.push(request.signal);
        return required(responses.at(signals.length - 1));
      },
    });
    const snapshots: Array<typeof resource.snapshot> = [];
    resource.subscribe((snapshot) => snapshots.push(snapshot));

    const firstCompletion = resource.request({ filterQuery: "first", limit: 4 });
    const secondCompletion = resource.request({ filterQuery: "second", limit: 4 });
    expect(signals[0]?.aborted).toBe(true);
    second.resolve(result(0, [row(2)]));
    await expect(secondCompletion).resolves.toMatchObject({ kind: "ready", rows: [row(2)] });

    first.resolve(result(0, [row(1)]));
    await expect(firstCompletion).resolves.toMatchObject({
      kind: "ready",
      rows: [row(2)],
      discardCount: 1,
      discardedCount: 1,
    });
    expect(resource.snapshot.rows).toEqual([row(2)]);
    expect(resource.diagnostics).toMatchObject({ generation: 2n, requestCount: 2 });
    expect(snapshots.map((snapshot) => snapshot.kind)).toEqual(["loading", "loading", "ready"]);
  });

  it("retains the previous bounded page through loading and cancel", async () => {
    const pending = deferred<DataGridQueryResult>();
    let calls = 0;
    const resource = createDataGridQueryResource({
      reader: (_request) => {
        calls += 1;
        const responses = [result(4, [row(4), row(5)]), pending.promise];
        return required(responses.at(calls - 1));
      },
    });

    await resource.request({ offset: 4, limit: 2, activeId: "row-5" });
    const loading = resource.request({ offset: 8, limit: 2, activeId: "row-9" });
    expect(resource.snapshot).toMatchObject({
      kind: "loading",
      rows: [row(4), row(5)],
      start: 4,
    });

    const cancelled = resource.cancel();
    expect(cancelled).toMatchObject({ kind: "ready", rows: [row(4), row(5)], start: 4 });
    expect(resource.snapshot.kind).toBe("ready");
    pending.resolve(result(8, [row(8), row(9)]));
    await expect(loading).resolves.toMatchObject({ kind: "ready", rows: [row(4), row(5)] });
    expect(resource.snapshot.discardCount).toBe(1);
  });

  it("returns to a ready empty result when cancelling after an empty response", async () => {
    const pending = deferred<DataGridQueryResult>();
    const responses: readonly (DataGridQueryResult | PromiseLike<DataGridQueryResult>)[] = [
      { totalCount: 0, start: 0, rows: [] },
      pending.promise,
    ];
    let calls = 0;
    const resource = createDataGridQueryResource({
      reader: () => required(responses.at(calls++)),
    });

    await resource.request({ limit: 2 });
    const loading = resource.request({ offset: 4, limit: 2 });
    expect(resource.cancel()).toMatchObject({ kind: "ready", totalCount: 0, rows: [] });
    pending.resolve(result(4, [row(4)]));
    await expect(loading).resolves.toMatchObject({ kind: "ready", totalCount: 0, rows: [] });
  });

  it("publishes errors, retries the same query, and disposes owned work", async () => {
    const retryPending = deferred<DataGridQueryResult>();
    const signals: AbortSignal[] = [];
    let calls = 0;
    let disposed = 0;
    const responses: readonly (() => DataGridQueryResult | PromiseLike<DataGridQueryResult>)[] = [
      () => result(0, [row(0)]),
      () => Promise.reject<DataGridQueryResult>(new Error("backend unavailable")),
      () => retryPending.promise,
    ];
    const resource = createDataGridQueryResource({
      onDispose: () => {
        disposed += 1;
      },
      reader: (request) => {
        signals.push(request.signal);
        calls += 1;
        return required(responses.at(calls - 1))();
      },
    });

    await resource.request({ limit: 1, filterQuery: "ready" });
    await expect(resource.request({ limit: 1, filterQuery: "ready" })).resolves.toMatchObject({
      kind: "error",
      error: "query unavailable",
      rows: [row(0)],
    });
    const retry = resource.retry();
    expect(resource.snapshot).toMatchObject({ kind: "loading", rows: [row(0)] });
    resource.dispose();
    resource.dispose();
    expect(disposed).toBe(1);
    expect(signals.at(-1)?.aborted).toBe(true);
    retryPending.resolve(result(0, [row(9)]));
    await expect(retry).resolves.toMatchObject({ kind: "loading", rows: [row(0)] });
    expect(resource.disposed).toBe(true);
  });

  it("renders lifecycle states, bounded rows, focus, and disabled-row semantics", async () => {
    const pending = deferred<DataGridQueryResult>();
    const resource = createDataGridQueryResource({ reader: () => pending.promise });
    void resource.request({ limit: 2, activeId: "row-1" });
    const loading = DataGrid({
      id: "async-grid",
      label: "jobs",
      columns: Array.from({ length: 20 }, (_, index) => ({
        id: `column-${String(index)}`,
        label: `column-${String(index)}`,
      })),
      queryResource: resource,
      viewportColumns: 20,
      maxMaterializedRows: 2,
    });
    expect(loading.children[1]?.props.semantics).toMatchObject({
      role: "status",
      name: "jobs status",
    });

    pending.resolve(result(0, [row(0, true), row(1)]));
    await resource.request({ limit: 2, activeId: "row-1" });
    const ready = DataGrid({
      id: "async-grid",
      label: "jobs",
      columns: Array.from({ length: 20 }, (_, index) => ({
        id: `column-${String(index)}`,
        label: `column-${String(index)}`,
      })),
      queryResource: resource,
      viewportColumns: 20,
      maxMaterializedRows: 2,
    });
    expect(ready.children).toHaveLength(3);
    expect(ready.children[1]?.props.style).toMatchObject({
      layout: { direction: "column" },
      interaction: { disabled: true, focusable: false },
    });
    expect(ready.children[2]?.props.style).toMatchObject({
      interaction: { disabled: false, focusable: true },
    });
    expect(ready.children[2]?.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
    for (const columns of [20, 40, 80, 120]) {
      const resized = DataGrid({
        id: "async-grid",
        label: "jobs",
        columns: [{ id: "value", label: "value" }],
        queryResource: resource,
        viewportColumns: columns,
        maxMaterializedRows: 2,
      });
      expect(resized.children).toHaveLength(3);
    }
  });

  it("caps a retained page again when the grid asks for a smaller materialized window", async () => {
    const resource = createDataGridQueryResource({
      reader: () => ({
        ...result(
          100,
          Array.from({ length: 512 }, (_, index) => row(100 + index)),
        ),
        activeIndex: 300,
      }),
    });
    await resource.request({ offset: 100, limit: 512, activeId: "row-300" });

    const grid = DataGrid({
      id: "bounded-async-grid",
      columns: [{ id: "value", label: "value" }],
      queryResource: resource,
      viewportColumns: 80,
      maxMaterializedRows: 8,
    });
    expect(grid.children).toHaveLength(9);
    expect(grid.children.slice(1).map((child) => child.props.id)).toEqual(
      expect.arrayContaining(["bounded-async-grid:data-grid-row:key-row-300"]),
    );
  });

  it("rejects malformed rows and cells in an error snapshot", async () => {
    const missingId: DataGridRow = { id: "row-0", cells: [] };
    Object.defineProperty(missingId, "id", { value: undefined });
    const invalidCell: DataGridRow = { id: "row-0", cells: [] };
    Object.defineProperty(invalidCell, "cells", { value: [Symbol("invalid cell")] });
    const invalidMapCell: DataGridRow = { id: "row-0", cells: {} };
    Object.defineProperty(invalidMapCell.cells, "value", {
      value: { invalid: true },
      enumerable: true,
    });
    const invalidRich: DataGridRichCell = {};
    Object.defineProperty(invalidRich, "text", { value: 42, enumerable: true });
    const invalidRichRow: DataGridRow = { id: "row-0", cells: [invalidRich] };
    const malformed: readonly DataGridRow[][] = [
      [missingId],
      [invalidCell],
      [invalidMapCell],
      [invalidRichRow],
    ];
    for (const rows of malformed) {
      let calls = 0;
      const resource = createDataGridQueryResource({
        reader: () => {
          calls += 1;
          return { totalCount: 1, start: 0, rows };
        },
      });

      await expect(resource.request({ limit: 1 })).resolves.toMatchObject({
        kind: "error",
        status: "error",
        rows: [],
      });
      expect(calls).toBe(1);
    }
  });

  it("owns and freezes retained rows, cells, and rich cell values", async () => {
    const rich = {
      text: "before",
      value: "value-before",
      style: { layout: { gap: 1 } },
    };
    const sourceCells: DataGridCell[] = [rich];
    const sourceRow = { id: "row-0", cells: sourceCells };
    const resource = createDataGridQueryResource({
      reader: () => ({ totalCount: 1, start: 0, rows: [sourceRow] }),
    });

    const ready = await resource.request({ limit: 1 });
    const snapshotRow = ready.rows[0];
    const snapshotCell = firstCell(snapshotRow);
    expect(ready.kind).toBe("ready");
    expect(snapshotRow).not.toBe(sourceRow);
    expect(snapshotRow?.cells).not.toBe(sourceCells);
    expect(snapshotCell).not.toBe(rich);
    expect(snapshotCell).toMatchObject({ text: "before", value: "value-before" });
    expect(Object.isFrozen(snapshotRow)).toBe(true);
    expect(Object.isFrozen(snapshotRow?.cells)).toBe(true);
    expect(Object.isFrozen(snapshotCell)).toBe(true);
    sourceRow.id = "row-after";
    rich.text = "after";
    rich.value = "value-after";
    rich.style.layout.gap = 9;
    sourceCells[0] = { text: "replacement" };
    expect(snapshotCell).toMatchObject({ text: "before", value: "value-before" });
    expect(snapshotCell).toMatchObject({ style: { layout: { gap: 1 } } });
    expect(snapshotRow?.id).toBe("row-0");
  });

  it("bounds query text before normalization and rejects oversized identifiers", async () => {
    const requests: DataGridQueryRequest[] = [];
    const resource = createDataGridQueryResource({
      reader: (request) => {
        requests.push(request);
        return { totalCount: 0, start: 0, rows: [] };
      },
    });
    await expect(
      resource.request({ filterQuery: `${"x".repeat(1_000_000)}\nready` }),
    ).resolves.toMatchObject({ kind: "ready" });
    expect(requests[0]?.filterQuery?.length).toBe(4_096);

    const oversizedSort = await resource.request({ sortColumnId: "x".repeat(1_000_000) });
    expect(oversizedSort).toMatchObject({ kind: "error", status: "error" });
    const oversizedFilter = await resource.request({ filterColumnIds: ["x".repeat(1_000_000)] });
    expect(oversizedFilter).toMatchObject({ kind: "error", status: "error" });
    expect(requests).toHaveLength(1);
  });

  it("rejects non-string, non-number, and non-bigint query identities", async () => {
    const fields = ["activeId", "activeRowId", "selectedId"] as const;
    for (const field of fields) {
      let calls = 0;
      const resource = createDataGridQueryResource({
        reader: () => {
          calls += 1;
          return { totalCount: 0, start: 0, rows: [] };
        },
      });
      const query: DataGridQuery = {};
      Object.defineProperty(query, field, { value: {}, enumerable: true });
      await expect(resource.request(query)).resolves.toMatchObject({
        kind: "error",
        status: "error",
      });
      expect(calls).toBe(0);
    }
  });

  it("uses one bounded identity policy for queries and returned rows", async () => {
    const invalidIdentities: readonly unknown[] = [
      "x".repeat(1_000_000),
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      -1n,
      10n ** 257n,
    ];
    for (const identity of invalidIdentities) {
      let queryCalls = 0;
      const queryResource = createDataGridQueryResource({
        reader: () => {
          queryCalls += 1;
          return { totalCount: 0, start: 0, rows: [] };
        },
      });
      const query: DataGridQuery = {};
      Object.defineProperty(query, "activeId", { value: identity, enumerable: true });
      await expect(queryResource.request(query)).resolves.toMatchObject({
        kind: "error",
        status: "error",
      });
      expect(queryCalls).toBe(0);

      let resultCalls = 0;
      const invalidRow: DataGridRow = { id: "valid", cells: [] };
      Object.defineProperty(invalidRow, "id", { value: identity, enumerable: true });
      const resultResource = createDataGridQueryResource({
        reader: () => {
          resultCalls += 1;
          return { totalCount: 1, start: 0, rows: [invalidRow] };
        },
      });
      await expect(resultResource.request({ limit: 1 })).resolves.toMatchObject({
        kind: "error",
        status: "error",
      });
      expect(resultCalls).toBe(1);
    }
  });

  it("rejects oversized cell, style, and props maps before reading their values", async () => {
    const cases: readonly ((reads: { value: number }) => DataGridRow)[] = [
      (reads) => ({ id: "cell-map", cells: oversizedPropertyMap(reads) }),
      (reads) => {
        const rich: DataGridCell = { style: {} };
        Object.defineProperty(rich, "style", {
          configurable: true,
          enumerable: true,
          value: oversizedPropertyMap(reads),
        });
        return { id: "style-map", cells: [rich] };
      },
      (reads) => {
        const element: DataGridCell = { kind: "text", key: null, props: {}, children: [] };
        Object.defineProperty(element, "props", {
          configurable: true,
          enumerable: true,
          value: oversizedPropertyMap(reads),
        });
        return { id: "props-map", cells: [element] };
      },
    ];
    for (const makeRow of cases) {
      const reads = { value: 0 };
      const resource = createDataGridQueryResource({
        reader: () => ({ totalCount: 1, start: 0, rows: [makeRow(reads)] }),
      });
      await expect(resource.request({ limit: 1 })).resolves.toMatchObject({
        kind: "error",
        status: "error",
      });
      expect(reads.value).toBe(0);
    }
  });

  it("turns hostile getters and proxies into typed query errors", async () => {
    const getterRow: DataGridRow = { id: "row-0", cells: [] };
    Object.defineProperty(getterRow, "id", {
      configurable: true,
      enumerable: true,
      get(): never {
        throw new Error("hostile getter");
      },
    });
    const getterResource = createDataGridQueryResource({
      reader: () => ({ totalCount: 1, start: 0, rows: [getterRow] }),
    });
    await expect(getterResource.request({ limit: 1 })).resolves.toMatchObject({
      kind: "error",
      status: "error",
    });

    const proxiedResult = new Proxy<DataGridQueryResult>(
      { totalCount: 1, start: 0, rows: [row(0)] },
      {
        ownKeys(): never {
          throw new Error("hostile ownKeys");
        },
      },
    );
    const proxyResource = createDataGridQueryResource({ reader: () => proxiedResult });
    await expect(proxyResource.request({ limit: 1 })).resolves.toMatchObject({
      kind: "error",
      status: "error",
    });
  });
});
