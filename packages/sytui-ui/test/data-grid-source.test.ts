import { describe, expect, it } from "vitest";

import {
  createDataGridSource,
  DataGrid,
  MAX_DATA_GRID_QUERY_ROWS,
  type DataGridCell,
  type DataGridQueryResult,
  type DataGridRow,
} from "../src/index.ts";

function row(index: number): DataGridRow {
  return { id: `row-${String(index)}`, cells: [String(index), index % 2 === 0 ? "ready" : "busy"] };
}

function isCellArray(value: DataGridRow["cells"]): value is readonly DataGridCell[] {
  return Array.isArray(value);
}

function firstCell(dataGridRow: DataGridRow | undefined): DataGridCell | undefined {
  if (dataGridRow === undefined) return undefined;
  if (isCellArray(dataGridRow.cells)) return dataGridRow.cells[0];
  return dataGridRow.cells["0"];
}

function oversizedRows(reads: number[]): readonly DataGridRow[] {
  const rows = Array.from({ length: MAX_DATA_GRID_QUERY_ROWS + 1 }, (_, index) => row(index));
  for (let index = 0; index < rows.length; index += 1) {
    const value = rows[index];
    if (value === undefined) throw new Error(`missing row ${String(index)}`);
    Object.defineProperty(rows, index, {
      configurable: true,
      enumerable: true,
      get(): DataGridRow {
        reads.push(index);
        return value;
      },
    });
  }
  return rows;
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

  it("starts indexed windows at the requested offset and keeps reads bounded", () => {
    const reads: number[] = [];
    const source = createDataGridSource({
      count: 100_000,
      getRow: (index) => {
        reads.push(index);
        return row(index);
      },
    });

    const result = source.query({
      offset: 50_000,
      limit: 12,
      signal: new AbortController().signal,
    });

    expect(reads).toEqual(Array.from({ length: 12 }, (_, index) => 50_000 + index));
    expect(result).toMatchObject({ start: 50_000, totalCount: 100_000 });
  });

  it("forwards a bounded query offset without enumerating the source", () => {
    const requests: Array<{ readonly offset: number; readonly limit: number }> = [];
    const source = createDataGridSource({
      count: 100_000,
      query: (request): DataGridQueryResult => {
        requests.push({ offset: request.offset, limit: request.limit });
        return { totalCount: 100_000, start: request.offset, rows: [row(request.offset)] };
      },
    });

    const element = DataGrid({
      id: "offset-grid",
      columns: [{ id: "value", label: "value" }],
      source,
      queryOffset: 50_000,
      maxMaterializedRows: 12,
      viewportColumns: 80,
    });

    expect(requests).toEqual([{ offset: 50_000, limit: 12 }]);
    expect(element.children[1]?.props.id).toBe("offset-grid:data-grid-row:key-row-50000");
  });

  it("bounds direct source query text and identifiers before invoking the reader", () => {
    let calls = 0;
    let requestFilterLength: number | undefined;
    const source = createDataGridSource({
      count: 1,
      query: (request) => {
        calls += 1;
        requestFilterLength = request.filterQuery?.length;
        return { totalCount: 0, start: 0, rows: [] };
      },
    });

    source.query({
      filterQuery: "x".repeat(1_000_000),
      offset: 0,
      limit: 1,
      signal: new AbortController().signal,
    });
    expect(calls).toBe(1);
    expect(requestFilterLength).toBe(4_096);

    expect(() =>
      source.query({
        filterColumnIds: ["x".repeat(1_000_000)],
        offset: 0,
        limit: 1,
        signal: new AbortController().signal,
      }),
    ).toThrow(RangeError);
    expect(() =>
      source.query({
        sortColumnId: "x".repeat(1_000_000),
        offset: 0,
        limit: 1,
        signal: new AbortController().signal,
      }),
    ).toThrow(RangeError);
    expect(calls).toBe(1);
  });

  it("clamps an indexed active window to the end of the source", () => {
    const reads: number[] = [];
    const source = createDataGridSource({
      count: 10,
      findIndex: () => 9,
      getRow: (index) => {
        reads.push(index);
        return row(index);
      },
    });

    const result = source.query({
      activeId: "row-9",
      offset: 0,
      limit: 4,
      signal: new AbortController().signal,
    });

    expect(reads).toEqual([6, 7, 8, 9]);
    expect(result).toMatchObject({ start: 6, activeIndex: 9, totalCount: 10 });
  });

  it("ignores an indexed active position outside the source count", () => {
    const reads: number[] = [];
    const source = createDataGridSource({
      count: 4,
      findIndex: () => 4,
      getRow: (index) => {
        reads.push(index);
        return row(index);
      },
    });

    const result = source.query({
      activeId: "missing",
      offset: 1,
      limit: 2,
      signal: new AbortController().signal,
    });

    expect(reads).toEqual([1, 2]);
    expect(result).toMatchObject({ start: 1, totalCount: 4 });
    expect(result.activeIndex).toBeUndefined();
  });

  it("clamps query windows so rows stay within the filtered total", () => {
    const source = createDataGridSource({
      count: 20,
      query: () => ({ totalCount: 3, start: 100, rows: [row(0), row(1), row(2)] }),
    });

    expect(source.query({ offset: 0, limit: 4, signal: new AbortController().signal })).toEqual({
      totalCount: 3,
      start: 0,
      rows: [row(0), row(1), row(2)],
    });
  });

  it("owns and freezes rows returned directly by a source", () => {
    const rich = { text: "before", style: { layout: { gap: 1 } } };
    const sourceCells = [rich];
    const sourceRow = { id: "row-0", cells: sourceCells };
    const source = createDataGridSource({
      count: 1,
      query: () => ({ totalCount: 1, start: 0, rows: [sourceRow] }),
    });

    const snapshot = source.query({ offset: 0, limit: 1, signal: new AbortController().signal });
    const snapshotRow = snapshot.rows[0];
    const snapshotCell = firstCell(snapshotRow);
    expect(snapshotRow).not.toBe(sourceRow);
    expect(snapshotCell).not.toBe(rich);
    expect(Object.isFrozen(snapshotRow)).toBe(true);
    expect(Object.isFrozen(snapshotRow?.cells)).toBe(true);
    expect(Object.isFrozen(snapshotCell)).toBe(true);

    sourceRow.id = "row-after";
    rich.text = "after";
    rich.style.layout.gap = 9;
    expect(snapshotRow?.id).toBe("row-0");
    expect(snapshotCell).toMatchObject({ text: "before", style: { layout: { gap: 1 } } });
  });

  it("rejects mixed eager and source-owned row authorities before querying", () => {
    let queries = 0;
    const source = createDataGridSource({
      count: 1,
      query: () => {
        queries += 1;
        return { totalCount: 1, start: 0, rows: [row(0)] };
      },
    });

    const mixedProps = {
      id: "mixed-grid",
      columns: [{ id: "value", label: "value" }],
      rows: [row(0)],
      source,
      viewportColumns: 80,
    };

    expect(() =>
      // @ts-expect-error A grid cannot combine eager rows with a lazy source.
      DataGrid(mixedProps),
    ).toThrow("DataGrid rows cannot be combined with source or dataSource");
    expect(queries).toBe(0);
  });

  it("rejects mixed eager rows and the dataSource alias before querying", () => {
    let queries = 0;
    const source = createDataGridSource({
      count: 1,
      query: () => {
        queries += 1;
        return { totalCount: 1, start: 0, rows: [row(0)] };
      },
    });

    const mixedProps = {
      id: "mixed-grid-alias",
      columns: [{ id: "value", label: "value" }],
      rows: [row(0)],
      dataSource: source,
      viewportColumns: 80,
    };

    expect(() =>
      // @ts-expect-error A grid cannot combine eager rows with the source alias.
      DataGrid(mixedProps),
    ).toThrow("DataGrid rows cannot be combined with source or dataSource");
    expect(queries).toBe(0);
  });

  it("rejects both lazy authorities before querying either source", () => {
    let sourceQueries = 0;
    let aliasQueries = 0;
    const source = createDataGridSource({
      count: 1,
      query: () => {
        sourceQueries += 1;
        return { totalCount: 1, start: 0, rows: [row(0)] };
      },
    });
    const dataSource = createDataGridSource({
      count: 1,
      query: () => {
        aliasQueries += 1;
        return { totalCount: 1, start: 0, rows: [row(0)] };
      },
    });

    const mixedProps = {
      id: "mixed-sources",
      columns: [{ id: "value", label: "value" }],
      source,
      dataSource,
      viewportColumns: 80,
    };

    expect(() =>
      // @ts-expect-error A grid cannot combine source and its dataSource alias.
      DataGrid(mixedProps),
    ).toThrow("DataGrid source cannot be combined with dataSource");
    expect(sourceQueries).toBe(0);
    expect(aliasQueries).toBe(0);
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

  it.each([
    ["filtering", { filterQuery: "ready" }],
    ["sorting", { sortColumnId: "value", sortDirection: "ascending" as const }],
    ["identity lookup", { activeId: "row-500" }],
  ] as const)("rejects oversized eager rows before %s scans", (_operation, props) => {
    const reads: number[] = [];

    expect(() =>
      DataGrid({
        id: "bounded-eager-grid",
        columns: [{ id: "value", label: "value" }],
        rows: oversizedRows(reads),
        viewportColumns: 80,
        ...props,
      }),
    ).toThrow(/provide a source or dataSource/u);
    expect(reads).toEqual([]);
  });
});
