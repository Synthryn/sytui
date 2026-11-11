import { describe, expect, it } from "vitest";

import { TableController, type TableSnapshot } from "../../src/controllers/selection.ts";
import type { ControllerResult } from "../../src/controllers/shared.ts";

function value<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const rows = [
  { id: "one", label: "one" },
  { id: "two", label: "two" },
  { id: "three", label: "three" },
] as const;

const columns = [
  { id: "name", label: "name" },
  { id: "state", label: "state" },
  { id: "age", label: "age" },
] as const;

describe("TableController", () => {
  it("uses one target for keyboard and pointer cell selection", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "cell",
      selectionMode: "multiple",
      viewport: { rowCount: 2, columnCount: 2 },
    });

    value(controller.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    const keyboard = value(controller.dispatch({ kind: "keyboard", key: " " }));
    const pointer = value(
      controller.dispatch({
        kind: "pointer",
        gesture: "activate",
        row: 0,
        column: 1,
      }),
    );

    expect(keyboard.snapshot.activeCell).toEqual({ rowId: "one", columnId: "state" });
    expect(pointer.snapshot.activeCell).toEqual(keyboard.snapshot.activeCell);
    expect(pointer.snapshot.selectedCells).toEqual([{ rowId: "one", columnId: "state" }]);
  });

  it("retains row and column identities through data, resize, and viewport changes", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "cell",
      activeCell: { rowId: "three", columnId: "age" },
      selectedCells: [{ rowId: "three", columnId: "age" }],
      viewport: { rowCount: 1, columnCount: 1 },
    });

    expect(controller.snapshot.viewport).toMatchObject({ rowOffset: 2, columnOffset: 2 });
    value(controller.setItems([{ id: "inserted", label: "inserted" }, rows[0], rows[1], rows[2]]));
    expect(controller.snapshot.activeCell).toEqual({ rowId: "three", columnId: "age" });
    expect(controller.snapshot.viewport.rowOffset).toBe(3);

    value(controller.setColumns([columns[2], columns[0], columns[1]]));
    expect(controller.snapshot.activeCell).toEqual({ rowId: "three", columnId: "age" });
    expect(controller.snapshot.activeColumnIndex).toBe(0);

    value(controller.resize({ rowCount: 3, columnCount: 2 }));
    expect(controller.snapshot.viewport).toMatchObject({ rowOffset: 1, columnOffset: 0 });

    value(controller.setItems(rows));
    expect(controller.snapshot.activeCell).toEqual({ rowId: "three", columnId: "age" });
    expect(controller.snapshot.selectedCells).toEqual([{ rowId: "three", columnId: "age" }]);
  });

  it("moves column cursors and maps visible pointer coordinates", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "column",
      selectionMode: "multiple",
      activeCell: { rowId: "two", columnId: "state" },
      viewport: { rowOffset: 1, columnOffset: 1, rowCount: 1, columnCount: 1 },
    });

    const moved = value(controller.dispatch({ kind: "keyboard", key: "ArrowRight" }));
    expect(moved.snapshot.activeColumnId).toBe("age");
    value(controller.scrollTo(1, 1));
    const clicked = value(
      controller.dispatch({ kind: "pointer", gesture: "activate", row: 0, column: 0 }),
    );
    expect(clicked.snapshot.activeCell).toEqual({ rowId: "two", columnId: "state" });
    expect(clicked.snapshot.selectedColumnIds).toEqual(["state"]);
  });

  it("keeps focused cells visible and exposes a bounded virtual window", () => {
    const controller = new TableController({
      items: Array.from({ length: 100 }, (_, index) => ({
        id: `row-${String(index)}`,
        label: `row ${String(index)}`,
      })),
      columns: ["name", "state"],
      cursorType: "cell",
      activeCell: { rowId: "row-99", columnId: "state" },
      viewport: { rowCount: 4, columnCount: 1 },
    });

    expect(controller.snapshot.viewport.rowOffset).toBe(96);
    expect(controller.visibleRows()).toHaveLength(4);
    expect(controller.visibleRows()[0]?.id).toBe("row-96");
    expect(controller.visibleColumns().map((column) => column.id)).toEqual(["state"]);

    value(controller.scrollTo(20, 0));
    expect(controller.snapshot.viewport.rowOffset).toBe(20);
    value(controller.scrollToVisible());
    expect(controller.snapshot.viewport.rowOffset).toBe(96);
  });

  it("retains the selection model when a focused row is removed", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "cell",
      selectedCells: [{ rowId: "two", columnId: "state" }],
      activeCell: { rowId: "two", columnId: "state" },
      controlled: true,
    });

    const updated = value(controller.setItems([rows[0], rows[2]]));
    expect(updated.activeCell).toEqual({ rowId: "three", columnId: "state" });
    expect(updated.selectedCells).toEqual([]);
    expect(updated.activeId).toBe("three");
  });

  it("keeps the table snapshot compatible with selection consumers", () => {
    const controller = new TableController({ items: rows, columns });
    const snapshot: TableSnapshot = controller.snapshot;
    expect(snapshot.kind).toBe("selection");
    expect(snapshot.selectedIds).toEqual(["one"]);
  });

  it("retains row navigation compatibility while tracking the focused cell", () => {
    const controller = new TableController({ items: rows, columns });
    const moved = value(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    expect(moved).toMatchObject({ snapshot: { activeId: "two", activeIndex: 1 } });
    expect(moved.snapshot.activeCell).toEqual({ rowId: "two", columnId: "name" });
  });

  it("prefers stable row and column identities over absolute pointer coordinates", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "cell",
      activeCell: { rowId: "one", columnId: "name" },
      viewport: { rowOffset: 1, columnOffset: 1, rowCount: 1, columnCount: 1 },
    });

    const result = value(
      controller.dispatch({
        kind: "pointer",
        gesture: "activate",
        itemId: "two",
        targetId: "age",
        index: 1,
        row: 99,
        column: 99,
      }),
    );

    expect(result.snapshot.activeCell).toEqual({ rowId: "two", columnId: "age" });
    expect(result.snapshot.selectedCells).toEqual([{ rowId: "two", columnId: "age" }]);
  });

  it("uses the active row when a stable column header has no row target", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "column",
      activeCell: { rowId: "two", columnId: "state" },
      viewport: { rowOffset: 1, columnOffset: 0, rowCount: 1, columnCount: 1 },
    });

    const result = value(
      controller.dispatch({
        kind: "pointer",
        gesture: "activate",
        targetId: "age",
        column: 99,
        row: 99,
      }),
    );

    expect(result.snapshot.activeCell).toEqual({ rowId: "two", columnId: "age" });
    expect(result.snapshot.selectedColumnIds).toEqual(["age"]);
  });

  it("keeps single selection cardinality across initial state and select-all", () => {
    const cell = new TableController({
      items: rows,
      columns,
      cursorType: "cell",
      selectionMode: "single",
      selectedCells: [
        { rowId: "two", columnId: "state" },
        { rowId: "three", columnId: "age" },
      ],
      activeCell: { rowId: "two", columnId: "state" },
    });
    expect(cell.snapshot.selectedCells).toEqual([{ rowId: "two", columnId: "state" }]);
    expect(
      value(cell.dispatch({ kind: "command", commandId: "table.select-all" })).snapshot
        .selectedCells,
    ).toEqual([{ rowId: "two", columnId: "state" }]);

    const column = new TableController({
      items: rows,
      columns,
      cursorType: "column",
      selectionMode: "single",
      selectedColumnIds: ["state", "age"],
      activeCell: { rowId: "one", columnId: "state" },
    });
    expect(column.snapshot.selectedColumnIds).toEqual(["state"]);
    expect(
      value(column.dispatch({ kind: "command", commandId: "table.select-all" })).snapshot
        .selectedColumnIds,
    ).toEqual(["state"]);
  });

  it("derives a consistent focused row and cell from controlled aliases", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "cell",
      activeRowId: "one",
      activeCell: { rowId: "two", columnId: "state" },
    });
    expect(controller.snapshot.activeId).toBe("two");
    expect(controller.snapshot.activeCell).toEqual({ rowId: "two", columnId: "state" });

    value(controller.setState({ activeRowId: "three" }));
    expect(controller.snapshot.activeId).toBe("three");
    expect(controller.snapshot.activeCell).toEqual({ rowId: "three", columnId: "state" });

    value(controller.setState({ activeColumnId: null }));
    expect(controller.snapshot.activeId).toBeNull();
    expect(controller.snapshot.activeCell).toBeNull();

    value(controller.setState({ activeCell: null, activeRowId: "one" }));
    expect(controller.snapshot.activeId).toBeNull();
    expect(controller.snapshot.activeCell).toBeNull();
  });

  it("never creates selection for a none cursor", () => {
    const controller = new TableController({
      items: rows,
      columns,
      cursorType: "none",
      activeCell: { rowId: "two", columnId: "state" },
    });

    expect(controller.snapshot.selectedIds).toEqual([]);
    expect(controller.snapshot.selectedCells).toEqual([]);
    expect(controller.snapshot.selectedColumnIds).toEqual([]);
    expect(value(controller.dispatch({ kind: "keyboard", key: " " }))).toMatchObject({
      changed: false,
      snapshot: { selectedIds: [], selectedCells: [], selectedColumnIds: [] },
    });
    expect(
      value(controller.dispatch({ kind: "command", commandId: "table.select-all" })),
    ).toMatchObject({
      changed: false,
      snapshot: { selectedIds: [], selectedCells: [], selectedColumnIds: [] },
    });
  });
});
