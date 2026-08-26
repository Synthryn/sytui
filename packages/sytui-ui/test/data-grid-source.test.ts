import { describe, expect, it } from "vitest";

import {
  createDataGridSource,
  DataGrid,
  type DataGridQueryResult,
  type DataGridRow,
} from "../src/index.ts";

function row(index: number): DataGridRow {
  return { id: `row-${String(index)}`, cells: [String(index), index % 2 === 0 ? "ready" : "busy"] };
}

describe("DataGrid bounded sources", () => {
  it("asks a source-owned query for only the scene window", () => {
    const requests: Array<{ readonly limit: number; readonly query: string | undefined }> = [];
    const source = createDataGridSource({
      count: 100_000,
      query: (request): DataGridQueryResult => {
        requests.push({ limit: request.limit, query: request.filterQuery });
        return {
          totalCount: 3,
          start: 1,
          rows: [row(1), row(2), row(3)],
        };
      },
    });

    const element = DataGrid({
      id: "results",
      columns: [
        { id: "id", label: "id" },
        { id: "state", label: "state" },
      ],
      source,
      filterQuery: "ready",
      maxMaterializedRows: 3,
      viewportColumns: 80,
    });

    expect(requests).toEqual([{ limit: 3, query: "ready" }]);
    expect(element.children.slice(1).map((child) => child.props.id)).toEqual([
      "results:data-grid-row:key-row-1",
      "results:data-grid-row:key-row-2",
      "results:data-grid-row:key-row-3",
    ]);
    expect(element.props).toMatchObject({
      semantics: { value: "3 matching rows for ready" },
    });
  });

  it("reveals an indexed active row without scanning the source", () => {
    const reads: number[] = [];
    const lookups: string[] = [];
    const source = createDataGridSource({
      count: 100_000,
      findIndex: (id) => {
        lookups.push(String(id));
        return 75_000;
      },
      getRow: (index) => {
        reads.push(index);
        return row(index);
      },
    });

    const result = source.query({
      activeId: "row-75000",
      offset: 0,
      limit: 8,
      signal: new AbortController().signal,
    });

    expect(lookups).toEqual(["row-75000"]);
    expect(reads).toHaveLength(8);
    expect(reads[0]).toBe(74_996);
    expect(result).toMatchObject({ start: 74_996, activeIndex: 75_000, totalCount: 100_000 });
  });

  it("cancels the previous query and releases indexed source state on dispose", () => {
    const signals: AbortSignal[] = [];
    let disposed = 0;
    const source = createDataGridSource({
      count: 2,
      onDispose: () => {
        disposed += 1;
      },
      query: (request): DataGridQueryResult => {
        signals.push(request.signal);
        return { totalCount: 0, start: 0, rows: [] };
      },
    });
    const firstSignal = new AbortController();
    source.query({ offset: 0, limit: 1, signal: firstSignal.signal });
    source.query({ offset: 0, limit: 1, signal: new AbortController().signal });
    expect(signals[0]?.aborted).toBe(true);

    source.dispose();
    expect(disposed).toBe(1);
    expect(source.disposed).toBe(true);
    expect(signals[1]?.aborted).toBe(true);
    expect(source.query({ offset: 0, limit: 1, signal: new AbortController().signal })).toEqual({
      totalCount: 0,
      start: 0,
      rows: [],
    });
  });
});
