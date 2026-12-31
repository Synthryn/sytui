import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table, type TableProps } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { find } from "./centering-support.ts";
import { mount, unmountAll } from "./support.ts";

function fruit(props: Partial<TableProps>, names = ["Apple", "Banana", "Cherry"]): ReactElement {
  return h(
    Table,
    { "aria-label": "Fruit", ...props },
    h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
    h(
      TableBody,
      { renderEmptyState: () => "No results" },
      ...names.map((name) => h(Row, { id: name, key: name }, h(Cell, null, name))),
    ),
  );
}

const lines = (frame: string): string[] => frame.split("\n").map((line) => line.trimEnd());

describe("Table", () => {
  afterEach(unmountAll);

  it("keeps a selected row's fill off the lines around it", async () => {
    const view = await mount(fruit({ selectionMode: "single", defaultSelectedKeys: ["Banana"] }), {
      columns: 30,
      rows: 12,
      painted: true,
    });
    const row = find(view, "Banana").row;
    const fill = view.cellAt(row, 20).background;
    expect(view.cellAt(row - 1, 20).background).not.toEqual(fill);
    expect(view.cellAt(row + 1, 20).background).not.toEqual(fill);
  });

  it("adds a TableHeader's className to the header row", async () => {
    const view = await mount(
      h(
        Table,
        { "aria-label": "Fruit" },
        h(
          TableHeader,
          { className: "bg-destructive" },
          h(Column, { id: "name", isRowHeader: true }, "Name"),
        ),
        h(TableBody, null, h(Row, { id: "Apple" }, h(Cell, null, "Apple"))),
      ),
      { columns: 30, rows: 8, painted: true },
    );
    expect(view.cell("Name").background).not.toEqual(view.cell("Apple").background);
  });

  it("writes a selected row that is disabled apart from a selected one", async () => {
    const view = await mount(
      fruit({
        selectionMode: "multiple",
        defaultSelectedKeys: ["Apple", "Banana"],
        disabledKeys: ["Banana"],
        disabledBehavior: "all",
      }),
      { columns: 30, rows: 12, painted: true },
    );
    expect(view.cell("Banana").foreground).not.toEqual(view.cell("Apple").foreground);
  });

  it("closes right after its last row", async () => {
    const view = await mount(fruit({}), { columns: 30, rows: 14 });
    const frame = lines(view.frame());
    expect(frame[find(view, "Cherry").row + 1]).toMatch(/^╰/u);
  });

  it("writes the empty state where a cell's text goes", async () => {
    const view = await mount(fruit({}, []), { columns: 30, rows: 8 });
    expect(find(view, "No results").column).toBe(find(view, "Name").column);
  });

  it("draws a line under the header of a windowed table", async () => {
    const view = await mount(h(Virtualizer, null, fruit({ className: "h-[8lh]" })), {
      columns: 30,
      rows: 10,
    });
    const frame = lines(view.frame());
    expect(frame[find(view, "Name").row + 1]).toContain("────");
    expect(frame[find(view, "Name").row + 2]).toContain("Apple");
  });

  it("gives every header cell of grouped columns its own key", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await mount(
      h(
        Table,
        { "aria-label": "Grouped" },
        h(
          TableHeader,
          null,
          h(Column, { id: "a", isRowHeader: true }, "Alone"),
          h(Column, { id: "b" }, "Beside"),
          h(Column, { id: "g", title: "Group" }, h(Column, { id: "c" }, "C")),
          h(Column, { id: "d" }, "Last"),
        ),
        h(
          TableBody,
          null,
          h(
            Row,
            { id: "r" },
            h(Cell, null, "1"),
            h(Cell, null, "2"),
            h(Cell, null, "3"),
            h(Cell, null, "4"),
          ),
        ),
      ),
      { columns: 40, rows: 8 },
    );
    expect([...error.mock.calls, ...warn.mock.calls].join("\n")).not.toContain("same key");
    error.mockRestore();
    warn.mockRestore();
  });
});

describe("GridList", () => {
  afterEach(unmountAll);

  it.each([false, true])("stacks its rows with no gap (pixel route: %s)", async (pixel) => {
    const view = await mount(
      h(
        PixelRouteContext.Provider,
        { value: pixel },
        h(
          GridList,
          { "aria-label": "Fruit" },
          h(GridListItem, { id: "a" }, "Apple"),
          h(GridListItem, { id: "b" }, "Banana"),
        ),
      ),
      { columns: 30, rows: 6 },
    );
    expect(find(view, "Banana").row - find(view, "Apple").row).toBe(1);
  });
});
