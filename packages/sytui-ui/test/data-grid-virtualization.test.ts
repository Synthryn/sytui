import { describe, expect, it } from "vitest";

import {
  createDataGridColumnModel,
  createDataGridSource,
  createDataGridState,
  DataGrid,
  RichText,
  TableController,
  Text,
  type DataGridColumnDefinition,
  type DataGridQueryRequest,
  type DataGridRow,
} from "../src/index.ts";
import { projectUi } from "./helpers.ts";

const TARGET_ID = "row-7500";
const WINDOW_SIZE = 6;

function fixtureRow(index: number): DataGridRow {
  const id = `row-${String(index)}`;
  return {
    id,
    cells: {
      name:
        id === TARGET_ID
          ? {
              content: RichText({ runs: [{ text: id, tone: "accent" }] }),
              label: "Name",
              text: id,
            }
          : id,
      score: index,
      state: index % 2 === 0 ? "ready" : "busy",
    },
  };
}

type FixtureNode = ReturnType<typeof projectUi>["nodes"][number];

function nodeIdsByName(nodes: readonly FixtureNode[]): Readonly<Record<string, FixtureNode["id"]>> {
  const ids: Record<string, FixtureNode["id"]> = {};
  for (const node of nodes) {
    const name = node.semantics?.name;
    if (name !== undefined) ids[name] = node.id;
  }
  return ids;
}

function nodeKindsByName(nodes: readonly FixtureNode[]): Readonly<Record<string, string>> {
  const kinds: Record<string, string> = {};
  for (const node of nodes) {
    const name = node.semantics?.name;
    if (name !== undefined) kinds[name] = node.kind;
  }
  return kinds;
}

function createLargeDataGridFixture() {
  let records = Array.from({ length: 10_000 }, (_, index) => fixtureRow(index));
  const scoreRenders: string[] = [];
  let columns: readonly DataGridColumnDefinition[] = [
    { id: "name", label: "Name", width: "content", resizable: true, resizeStep: 2 },
    { id: "state", label: "State", width: 8 },
    {
      id: "score",
      label: "Score",
      width: 8,
      renderCell: (value, context) => {
        scoreRenders.push(String(context.row.id));
        return Text({ text: typeof value === "number" ? String(value) : "", tone: "accent" });
      },
    },
  ];
  const state = createDataGridState(
    {
      filters: [
        { query: "ready", columnIds: ["state"] },
        { query: "row", columnIds: ["name"] },
      ],
      sorts: [
        { columnId: "score", direction: "descending" },
        { columnId: "name", direction: "ascending" },
      ],
    },
    columns,
  );
  const controller = new TableController({
    rows: records.map((row) => ({ id: String(row.id) })),
    columns,
    activeId: TARGET_ID,
    selectedId: TARGET_ID,
    cursorType: "row",
  });
  const columnModel = createDataGridColumnModel({
    columns,
    rows: [],
    initialState: { order: ["state", "name", "score"], widths: { name: 12 } },
  });

  const render = (viewportColumns: 20 | 80) => {
    scoreRenders.length = 0;
    let request: DataGridQueryRequest | undefined;
    let returnedIds: readonly string[] = [];
    const source = createDataGridSource({
      count: records.length,
      query: (nextRequest) => {
        request = nextRequest;
        const queried = records
          .filter((row) => {
            const index = Number(String(row.id).slice("row-".length));
            return String(row.id).startsWith("row-") && index % 2 === 0;
          })
          .toSorted((left, right) => {
            const leftScore = Number(String(left.id).slice("row-".length));
            const rightScore = Number(String(right.id).slice("row-".length));
            return rightScore - leftScore || String(left.id).localeCompare(String(right.id));
          });
        const activeId = nextRequest.activeId ?? nextRequest.activeRowId;
        const activeIndex = queried.findIndex((row) => String(row.id) === String(activeId));
        const start =
          activeIndex < 0
            ? nextRequest.offset
            : Math.max(
                0,
                Math.min(
                  activeIndex - Math.floor((nextRequest.limit - 1) / 2),
                  Math.max(0, queried.length - nextRequest.limit),
                ),
              );
        const rows = queried.slice(start, start + nextRequest.limit);
        returnedIds = rows.map((row) => String(row.id));
        return {
          totalCount: queried.length,
          start,
          rows,
          ...(activeIndex < 0 ? {} : { activeIndex }),
        };
      },
    });
    const element = DataGrid({
      id: "large-grid",
      label: "large records",
      columns,
      source,
      state,
      controller,
      columnModel,
      maxMaterializedRows: WINDOW_SIZE,
      viewportColumns,
    });
    const scene = projectUi(element);
    const target = scene.nodes.find(
      (node) => node.semantics?.role === "row" && node.semantics.name === `row ${TARGET_ID}`,
    );
    if (target === undefined) throw new Error("missing focused fixture row");
    const cells = scene.nodes.filter(
      (node) =>
        node.semantics?.role === "cell" && node.semantics?.relationships.includes(target.id),
    );
    const headers = scene.nodes.filter((node) => node.semantics?.role === "columnheader");
    return {
      request,
      returnedIds,
      scoreRenders: [...scoreRenders],
      rowIds: scene.nodes
        .filter(
          (node) => node.semantics?.role === "row" && node.semantics.name.startsWith("row row-"),
        )
        .map((node) => node.id),
      target: {
        id: target.id,
        focusable: target.style.interaction.focusable,
        selected: target.semantics?.state?.selected,
      },
      cells: nodeIdsByName(cells),
      cellKinds: nodeKindsByName(cells),
      headers: nodeIdsByName(headers),
    };
  };

  const update = (): void => {
    records = [
      { id: "inserted", cells: { name: "inserted", state: "ready", score: 20_000 } },
      ...records.filter((row) => row.id !== "row-10").toReversed(),
    ];
    const rowsUpdated = controller.setRows(records.map((row) => ({ id: String(row.id) })));
    if (!rowsUpdated.ok) throw new Error(rowsUpdated.error.code);
    columnModel.resize("name", { inputRoute: "keyboard", key: "ArrowRight" });
    columnModel.setOrder(["name", "score", "state"]);
    columns = ["score", "name", "state"].map((id) => {
      const column = columns.find((candidate) => candidate.id === id);
      if (column === undefined) throw new Error(`missing fixture column ${id}`);
      return column;
    });
    const columnsUpdated = controller.setColumns(columns);
    if (!columnsUpdated.ok) throw new Error(columnsUpdated.error.code);
  };

  return { columnModel, render, state, update };
}

describe("DataGrid virtualization", () => {
  it("keeps one large compound-query fixture bounded and identity-stable across modes", () => {
    const fixture = createLargeDataGridFixture();
    const wide = fixture.render(80);
    const narrow = fixture.render(20);
    expect(wide.request).toMatchObject({
      activeId: TARGET_ID,
      limit: WINDOW_SIZE,
      filters: fixture.state.filters,
      sorts: fixture.state.sorts,
    });
    expect(wide.returnedIds).toHaveLength(WINDOW_SIZE);
    expect(wide.rowIds).toHaveLength(WINDOW_SIZE);
    expect(wide.scoreRenders).toEqual(wide.returnedIds);
    expect(narrow.scoreRenders).toEqual(narrow.returnedIds);
    expect(narrow.target).toEqual(wide.target);
    expect(wide.target).toMatchObject({ focusable: true, selected: true });
    expect(narrow.cells).toEqual(wide.cells);
    expect(narrow.cellKinds).toEqual(wide.cellKinds);
    expect(wide.cellKinds.Name).toBe("View");

    fixture.update();
    const updated = fixture.render(80);
    const updatedRepeat = fixture.render(80);
    expect(updated.target).toEqual(wide.target);
    expect(updated.cells.Name).toBe(wide.cells.Name);
    expect(updated.cells.State).toBe(wide.cells.State);
    expect(updated.cells.Score).toBe(wide.cells.Score);
    expect(updated.headers.Name).toBe(wide.headers.Name);
    expect(updated.returnedIds).toHaveLength(WINDOW_SIZE);
    expect(updated.scoreRenders).toEqual(updated.returnedIds);
    expect(updatedRepeat).toMatchObject({
      returnedIds: updated.returnedIds,
      scoreRenders: updated.scoreRenders,
      rowIds: updated.rowIds,
      target: updated.target,
      cells: updated.cells,
      cellKinds: updated.cellKinds,
      headers: updated.headers,
    });
    expect(fixture.columnModel.state).toMatchObject({
      order: ["name", "score", "state"],
      widths: { name: 14 },
    });
  });
});
