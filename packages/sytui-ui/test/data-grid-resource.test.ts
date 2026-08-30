import { describe, expect, it } from "vitest";

import {
  createDataGridQueryResource,
  DataGrid,
  type DataGridQueryResult,
  type DataGridRow,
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
});
