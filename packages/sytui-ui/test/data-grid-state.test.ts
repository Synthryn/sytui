import { describe, expect, it } from "vitest";

import {
  applyDataGridState,
  createDataGridState,
  createDataGridSource,
  DataGrid,
  reconcileDataGridState,
  type DataGridState,
  type DataGridFilterRenderContext,
  type DataGridRow,
} from "../src/index.ts";
import { Text } from "../src/controls.ts";

const columns = [
  { id: "name", label: "Name" },
  { id: "score", label: "Score" },
] as const;

const rows: readonly DataGridRow[] = [
  { id: "first", cells: ["first", 10] },
  { id: "second", cells: ["second", 2] },
  { id: "third", cells: ["third", 2] },
];

describe("DataGrid sort/filter state", () => {
  it("normalizes stable column descriptors without mutating caller state", () => {
    const source = {
      sort: { columnId: "score", direction: "desc" as const },
      filter: { query: " ready ", columnId: "name" },
      selectedIds: ["second"],
    };
    const state = createDataGridState(source, columns);

    expect(state).toMatchObject({
      sort: { columnId: "score", direction: "descending" },
      filter: { query: "ready", columnIds: ["name"] },
      selectedId: "second",
    });
    expect(Object.isFrozen(state)).toBe(true);
    expect(source).toEqual({
      sort: { columnId: "score", direction: "desc" },
      filter: { query: " ready ", columnId: "name" },
      selectedIds: ["second"],
    });
  });

  it("retains row identities through refresh while dropping removed identities", () => {
    const previous = createDataGridState(
      {
        sort: { columnId: "score", direction: "ascending" },
        filter: { query: "second", columnIds: ["name"] },
        activeId: "second",
        focusedId: "second",
        selectedIds: ["second", "gone"],
      },
      columns,
    );
    const refreshed = reconcileDataGridState(
      previous,
      [
        { id: "new", cells: ["new", 4] },
        { id: "second", cells: ["second", 3] },
      ],
      columns,
    );

    expect(refreshed).toMatchObject({
      sort: { columnId: "score", direction: "ascending" },
      filter: { query: "second", columnIds: ["name"] },
      activeId: "second",
      focusedId: "second",
      selectedIds: ["second"],
      selectedId: "second",
    });
  });

  it("applies filtering and stable compound sorting without reordering caller rows", () => {
    const source = [...rows];
    const state = createDataGridState(
      {
        filters: [{ query: "", columnIds: ["name"] }],
        sorts: [
          { columnId: "score", direction: "ascending" },
          { columnId: "name", direction: "descending" },
        ],
      },
      columns,
    );
    const transformed = applyDataGridState(source, columns, state);

    expect(transformed.map((row) => row.id)).toEqual(["third", "second", "first"]);
    expect(source.map((row) => row.id)).toEqual(["first", "second", "third"]);
    expect(transformed).not.toBe(source);
  });

  it("leaves eager transformation explicit and passes immutable state to the hook", () => {
    const source = [...rows];
    let received: DataGridState | undefined;
    const element = DataGrid({
      id: "transform-grid",
      columns,
      rows: source,
      state: { sort: { columnId: "score", direction: "ascending" } },
      transformRows: (input, state) => {
        received = state;
        return input.toReversed();
      },
    });

    expect(received?.sort).toMatchObject({ columnId: "score", direction: "ascending" });
    expect(element.children.slice(1).map((row) => row.props.id)).toEqual([
      "transform-grid:data-grid-row:key-third",
      "transform-grid:data-grid-row:key-second",
      "transform-grid:data-grid-row:key-first",
    ]);
    expect(source.map((row) => row.id)).toEqual(["first", "second", "third"]);
  });

  it("exposes filter presentation context and stable sort events", () => {
    const filterChild = Text({ text: "filter" });
    const element = DataGrid({
      id: "state-grid",
      columns,
      rows,
      state: {
        sort: { columnId: "score", direction: "ascending" },
        filter: { query: "second", columnIds: ["name"] },
      },
      renderFilter: (context) => {
        expect(context).toMatchObject({
          query: "second",
          columnIds: ["name"],
          matchingRowCount: 1,
          totalRowCount: 3,
        });
        return filterChild;
      },
    });

    expect(element.children[0]).toBe(filterChild);
    expect(element.children[1]?.children[1]?.props).toMatchObject({
      text: "Score [ascending]",
      semantics: { value: "sorted ascending" },
    });
    expect(element.children[1]?.children[1]?.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "data-grid.sort",
        }),
      ]),
    );
  });

  it("keeps compound filters, sorts, and indicators aligned for eager and source rows", () => {
    const controlledState = {
      filters: [
        { query: "ready", columnIds: ["state"] },
        { query: "a", columnIds: ["name"] },
      ],
      sorts: [
        { columnId: "score", direction: "descending" as const },
        { columnId: "name", direction: "ascending" as const },
      ],
    };
    const sourceRows: readonly DataGridRow[] = [
      { id: "alpha-low", cells: ["alpha", "ready", 1] },
      { id: "beta-high", cells: ["beta", "ready", 2] },
      { id: "alpha-high", cells: ["alpha", "ready", 2] },
      { id: "alpha-busy", cells: ["alpha", "busy", 3] },
    ];
    const sourceColumns = [
      { id: "name", label: "Name" },
      { id: "state", label: "State" },
      { id: "score", label: "Score" },
    ] as const;
    const eager = DataGrid({
      id: "eager-parity",
      columns: sourceColumns,
      rows: sourceRows,
      state: controlledState,
      maxMaterializedRows: 8,
      viewportColumns: 80,
    });
    const source = createDataGridSource({
      count: sourceRows.length,
      query: (request) => {
        const queriedState = createDataGridState(
          { filters: request.filters, sorts: request.sorts },
          sourceColumns,
        );
        const queriedRows = applyDataGridState(sourceRows, sourceColumns, queriedState);
        return {
          totalCount: queriedRows.length,
          start: request.offset,
          rows: queriedRows.slice(request.offset, request.offset + request.limit),
        };
      },
    });
    const lazy = DataGrid({
      id: "lazy-parity",
      columns: sourceColumns,
      source,
      state: controlledState,
      maxMaterializedRows: 8,
      viewportColumns: 80,
    });

    expect(eager.children.slice(1).map((row) => row.props.label)).toEqual([
      "row alpha-high",
      "row beta-high",
      "row alpha-low",
    ]);
    expect(lazy.children.slice(1).map((row) => row.props.label)).toEqual([
      "row alpha-high",
      "row beta-high",
      "row alpha-low",
    ]);
    expect(eager.children[0]?.children.map((header) => header.props.text)).toEqual([
      "Name [ascending]",
      "State",
      "Score [descending]",
    ]);
    expect(lazy.children[0]?.children.map((header) => header.props.text)).toEqual([
      "Name [ascending]",
      "State",
      "Score [descending]",
    ]);
  });

  it("reports the full matching total instead of the materialized window", () => {
    const eagerRows = [
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `ready-${String(index)}`,
        cells: ["ready"],
      })),
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `busy-${String(index)}`,
        cells: ["busy"],
      })),
    ];
    let eagerContext: DataGridFilterRenderContext | undefined;
    DataGrid({
      id: "eager-count",
      columns: [{ id: "state", label: "State" }],
      rows: eagerRows,
      filter: { query: "ready", columnIds: ["state"] },
      maxMaterializedRows: 2,
      renderFilter: (context) => {
        eagerContext = context;
        return Text({ text: "filter" });
      },
      viewportColumns: 80,
    });

    expect(eagerContext).toMatchObject({ matchingRowCount: 10, totalRowCount: 20 });

    let sourceContext: DataGridFilterRenderContext | undefined;
    const source = createDataGridSource({
      count: 100,
      query: () => ({
        totalCount: 10,
        start: 0,
        rows: eagerRows.slice(0, 2),
      }),
    });
    DataGrid({
      id: "source-count",
      columns: [{ id: "state", label: "State" }],
      source,
      filter: { query: "ready", columnIds: ["state"] },
      maxMaterializedRows: 2,
      renderFilter: (context) => {
        sourceContext = context;
        return Text({ text: "filter" });
      },
      viewportColumns: 80,
    });

    expect(sourceContext).toMatchObject({ matchingRowCount: 10, totalRowCount: 100 });
  });
});
