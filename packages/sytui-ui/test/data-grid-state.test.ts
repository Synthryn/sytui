import { describe, expect, it } from "vitest";

import {
  applyDataGridState,
  createDataGridState,
  DataGrid,
  reconcileDataGridState,
  type DataGridState,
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
});
