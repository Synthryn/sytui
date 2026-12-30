import { createElement as h, type ReactElement } from "react";
import type { Key, Selection, SortDescriptor } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { LEAD_PAGES, OVERSCAN_PAGES } from "../../src/components/shared/virtualizer/layouts.ts";
import cellDoc from "../../../../showcase/src/docs/table/cell.doc.tsx";
import columnDoc from "../../../../showcase/src/docs/table/column.doc.tsx";
import rowDoc from "../../../../showcase/src/docs/table/row.doc.tsx";
import tableBodyDoc from "../../../../showcase/src/docs/table/table-body.doc.tsx";
import tableDoc from "../../../../showcase/src/docs/table/table.doc.tsx";
import tableHeaderDoc from "../../../../showcase/src/docs/table/table-header.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { latestFocusHost, publicInstanceOf, type DirectInstance } from "../../src/react/index.ts";
import { keysOf } from "./grid-support.ts";
import { focusAfter, focusedText, mountList } from "./list-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/table/${name}.doc.tsx`, import.meta.url).pathname;

const PEOPLE = [
  { id: "ann", name: "Ann", age: "31" },
  { id: "bob", name: "Bob", age: "42" },
  { id: "cy", name: "Cy", age: "27" },
] as const;

const table = (props: object = {}, columnProps: object = {}): ReactElement =>
  h(
    Table,
    { "aria-label": "People", ...props },
    h(
      TableHeader,
      null,
      h(Column, { id: "name", isRowHeader: true, ...columnProps }, "Name"),
      h(Column, { id: "age", ...columnProps }, "Age"),
    ),
    h(
      TableBody,
      null,
      ...PEOPLE.map((person) =>
        h(
          Row,
          { id: person.id, key: person.id },
          h(Cell, null, person.name),
          h(Cell, null, person.age),
        ),
      ),
    ),
  );

const nodes = (view: Mounted, role: string) =>
  view.accessibility().nodes.filter((node) => node.role === role);
const selectedRows = (view: Mounted): string[] =>
  nodes(view, "row")
    .filter((node) => node.state.selected)
    .map((node) => node.name);
function collect(instance: DirectInstance, role: string, into: DirectInstance[]): void {
  if (instance.props.role === role) into.push(instance);
  for (const child of instance.children) collect(child, role, into);
}

function rects(role: string): { column: number; row: number; width: number; height: number }[] {
  const found: DirectInstance[] = [];
  for (const root of latestFocusHost()?.roots() ?? []) collect(root, role, found);
  return found.map((instance) => {
    const rect = publicInstanceOf(instance).getRect();
    if (rect === null) throw new Error(`${role} has no placement`);
    return rect;
  });
}

const lines = (view: Mounted): string[] =>
  view
    .frame()
    .split("\n")
    .map((line) => line.trim());

const sized = (extra: object = {}): ReactElement =>
  h(
    Table,
    { "aria-label": "Sized", ...extra },
    h(
      TableHeader,
      null,
      h(Column, { id: "a", isRowHeader: true, width: 6 }, "A"),
      h(Column, { id: "b", width: "2fr" }, "B"),
      h(Column, { id: "c", width: "1fr" }, "C"),
    ),
    h(
      TableBody,
      null,
      h(Row, { id: "1" }, h(Cell, null, "a1"), h(Cell, null, "b1"), h(Cell, null, "c1")),
      h(Row, { id: "2" }, h(Cell, null, "a2"), h(Cell, null, "b2"), h(Cell, null, "c2")),
    ),
  );

describe("Table", () => {
  afterEach(unmountAll);

  it.each([
    ["table", tableDoc],
    ["table-header", tableHeaderDoc],
    ["column", columnDoc],
    ["table-body", tableBodyDoc],
    ["row", rowDoc],
    ["cell", cellDoc],
  ] as const)("documents %s", async (name, doc) => {
    expect((await checkDoc(doc, docPath(name))).size).toBeGreaterThan(0);
  });

  it("documents the unsupported features", () => {
    const text = JSON.stringify([
      tableDoc.a11y.notes,
      columnDoc.a11y.notes,
      rowDoc.a11y.notes,
      cellDoc.a11y.notes,
    ]);
    for (const unsupported of ["ColumnResizer", "onCellAction", "tree-grid"]) {
      expect(text, unsupported).toContain(unsupported);
    }
  });

  it("publishes a grid of rows, column headers and gridcells", async () => {
    const view = await mountList(table());
    view.getByRole("grid", { name: "People" });
    expect(nodes(view, "columnheader").map((node) => node.name)).toEqual(["Name", "Age"]);
    expect(nodes(view, "row")).toHaveLength(4);
    expect(nodes(view, "gridcell")).toHaveLength(6);
  });

  it("walks rows and cells with the keyboard", async () => {
    const view = await mountList(table());
    expect(await focusAfter(view, "{Tab}{Tab}")).toContain("Ann");
    expect(await focusAfter(view, "{ArrowDown}")).toContain("Bob");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Bob");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("42");
    expect(await focusAfter(view, "{ArrowUp}")).toBe("31");
    expect(await focusAfter(view, "{ArrowUp}")).toBe("Age");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
  });

  it("Home, End, PageUp, PageDown and Ctrl+Home/End move along the row, the rows and the table", async () => {
    const view = await mountList(table(), { columns: 40, rows: 8 });
    expect(await focusAfter(view, "{Tab}{Tab}")).toContain("Ann");
    expect(await focusAfter(view, "{End}")).toContain("Cy");
    expect(await focusAfter(view, "{Home}")).toContain("Ann");
    expect(await focusAfter(view, "{PageDown}")).toContain("Cy");
    expect(await focusAfter(view, "{PageUp}")).toContain("Ann");
    await view.user.keyboard("{ArrowDown}{ArrowRight}");
    expect(focusedText()).toBe("Bob");
    expect(await focusAfter(view, "{End}")).toBe("42");
    expect(await focusAfter(view, "{Home}")).toBe("Bob");
    expect(await focusAfter(view, "{Control>}{End}{/Control}")).toBe("27");
    expect(await focusAfter(view, "{Control>}{Home}{/Control}")).toBe("Ann");
  });

  it("mirrors Left and Right in a right-to-left locale", async () => {
    const view = await mountList(h(I18nProvider, { locale: "ar-EG" }, table()));
    await view.user.keyboard("{Tab}{Tab}");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("Ann");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("31");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("Ann");
    expect(await focusAfter(view, "{ArrowRight}")).toContain("Ann");
  });

  describe("sorting", () => {
    it("Enter on a sortable header reports the next descriptor and publishes aria-sort", async () => {
      const log: SortDescriptor[] = [];
      const view = await mountList(
        table(
          {
            sortDescriptor: { column: "name", direction: "ascending" },
            onSortChange: (descriptor: SortDescriptor) => log.push(descriptor),
          },
          { allowsSorting: true },
        ),
      );
      const sorts = () => nodes(view, "columnheader").map((node) => node.state.sort);
      expect(sorts()).toEqual(["ascending", undefined]);
      view.getByRole("columnheader", { name: "Name", sort: "ascending" });
      expect(view.queryByRole("columnheader", { name: "Age", sort: "ascending" })).toBeNull();
      await view.user.keyboard("{Tab}{Tab}{ArrowRight}{ArrowUp}");
      expect(focusedText()).toBe("Name▲");
      await view.user.keyboard("{Enter}");
      expect(log).toEqual([{ column: "name", direction: "descending" }]);
      await view.user.keyboard("{ArrowRight}{Enter}");
      expect(log.at(-1)).toEqual({ column: "age", direction: "ascending" });
    });

    it("a pointer press on a sortable header sorts its column", async () => {
      const log: SortDescriptor[] = [];
      const view = await mountList(
        table(
          { onSortChange: (descriptor: SortDescriptor) => log.push(descriptor) },
          { allowsSorting: true },
        ),
      );
      await view.user.press(view.getByText("Age"));
      expect(log).toEqual([{ column: "age", direction: "ascending" }]);
    });

    it("an unsorted column has no aria-sort and a press does nothing", async () => {
      const log: SortDescriptor[] = [];
      const view = await mountList(table({ onSortChange: (d: SortDescriptor) => log.push(d) }));
      expect(nodes(view, "columnheader").map((node) => node.state.sort)).toEqual([
        undefined,
        undefined,
      ]);
      await view.user.press(view.getByText("Name"));
      expect(log).toEqual([]);
    });
  });

  describe("selection", () => {
    it("a toggle table adds a checkbox column; a checkbox and a press select rows", async () => {
      const log: Selection[] = [];
      const view = await mountList(
        table({
          selectionMode: "multiple",
          onSelectionChange: (keys: Selection) => log.push(keys),
        }),
      );
      // The checkbox column has no cell node of its own: the checkbox is published in its row.
      expect(nodes(view, "gridcell")).toHaveLength(6);
      expect(nodes(view, "checkbox")).toHaveLength(4);
      await view.user.keyboard("{Tab}{Tab}{Space}");
      expect(selectedRows(view)).toHaveLength(1);
      expect(log.map(keysOf)).toEqual([["ann"]]);
      await view.user.keyboard("{ArrowDown}{Space}");
      expect(log.map(keysOf).at(-1)).toEqual(["ann", "bob"]);
      await view.user.keyboard("{Space}");
      expect(log.map(keysOf).at(-1)).toEqual(["ann"]);
    });

    it("the header checkbox selects every row and clears them", async () => {
      const log: Selection[] = [];
      const view = await mountList(
        table({
          selectionMode: "multiple",
          onSelectionChange: (keys: Selection) => log.push(keys),
        }),
      );
      const selectAll = view.getByRole("checkbox", { name: "Select all" });
      await view.user.press(selectAll);
      expect(log.map(keysOf)).toEqual(["all"]);
      expect(selectedRows(view)).toHaveLength(3);
      await view.user.press(view.getByRole("checkbox", { name: "Select all" }));
      expect(selectedRows(view)).toHaveLength(0);
      await view.user.keyboard("{Tab}{Control>}a{/Control}");
      expect(selectedRows(view)).toHaveLength(3);
      await view.user.keyboard("{Escape}");
      expect(selectedRows(view)).toHaveLength(0);
    });

    it("a single-selection table has no select-all and replaces its selection", async () => {
      const view = await mountList(table({ selectionMode: "single" }));
      expect(view.queryByRole("checkbox", { name: "Select all" })).toBeNull();
      await view.user.press(view.getByText("Ann"));
      await view.user.press(view.getByText("Bob"));
      expect(selectedRows(view)).toHaveLength(1);
    });

    it("a replace table has no checkbox column and Shift extends", async () => {
      const view = await mountList(
        table({ selectionMode: "multiple", selectionBehavior: "replace" }),
      );
      expect(nodes(view, "gridcell")).toHaveLength(6);
      await view.user.keyboard("{Tab}{Tab}{Space}{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
      expect(selectedRows(view)).toHaveLength(3);
    });

    it("disabled rows are not selectable", async () => {
      const view = await mountList(table({ selectionMode: "multiple", disabledKeys: ["bob"] }));
      await view.user.keyboard("{Tab}{ArrowDown}{Space}");
      expect(selectedRows(view)).toEqual([]);
    });
  });

  it("onRowAction runs for Enter and a press, with the row's key", async () => {
    const actions: Key[] = [];
    const view = await mountList(table({ onRowAction: (key: Key) => actions.push(key) }));
    await view.user.keyboard("{Tab}{Tab}{Enter}{ArrowDown}{Enter}");
    expect(actions).toEqual(["ann", "bob"]);
    await view.user.press(view.getByText("Cy"));
    expect(actions).toEqual(["ann", "bob", "cy"]);
  });

  it("renders renderEmptyState while there are no rows", async () => {
    const view = await mountList(
      h(
        Table,
        { "aria-label": "None" },
        h(TableHeader, null, h(Column, { id: "n", isRowHeader: true }, "Name")),
        h(TableBody, { renderEmptyState: () => "Nothing here", children: [] }),
      ),
    );
    view.getByText("Nothing here");
    expect(nodes(view, "gridcell")).toHaveLength(0);
  });

  describe("layout", () => {
    it("sizes header and body cells identically: fixed cells, then shares of the rest", async () => {
      await mount(sized(), { columns: 36, rows: 12 });
      const headers = rects("columnheader");
      const cells = rects("gridcell");
      // Shares split what is left after the cells' padding, as flexbox does.
      expect(headers.map((rect) => rect.width)).toEqual([6, 18, 10]);
      expect(headers.map((rect) => rect.column)).toEqual([1, 7, 25]);
      for (const row of [0, 1]) {
        expect(cells.slice(row * 3, row * 3 + 3).map((rect) => [rect.column, rect.width])).toEqual(
          headers.map((rect) => [rect.column, rect.width]),
        );
      }
      expect(headers.every((rect) => rect.row === 1)).toBe(true);
      // Every row is its text and its divider, so the text sits midway between two lines.
      expect(cells.map((rect) => rect.row)).toEqual([3, 3, 3, 5, 5, 5]);
    });

    it("respects percentages, minWidth and maxWidth", async () => {
      await mount(
        h(
          Table,
          { "aria-label": "Bounds" },
          h(
            TableHeader,
            null,
            h(Column, { id: "a", isRowHeader: true, width: "25%" }, "A"),
            h(Column, { id: "b", width: 20, maxWidth: 8 }, "B"),
            h(Column, { id: "c", minWidth: 20 }, "C"),
          ),
          h(
            TableBody,
            null,
            h(Row, { id: "1" }, h(Cell, null, "1"), h(Cell, null, "2"), h(Cell, null, "3")),
          ),
        ),
        { columns: 40, rows: 4 },
      );
      expect(rects("columnheader").map((rect) => rect.width)).toEqual([10, 8, 20]);
    });

    it("a selection column takes its own width ahead of the others", async () => {
      await mount(sized({ selectionMode: "multiple" }), { columns: 36, rows: 6 });
      const headers = rects("columnheader");
      const [first, second] = headers;
      expect([first?.column, first?.width]).toEqual([1, 5]);
      expect(second?.width).toBe(6);
      expect(headers.map((rect) => rect.column)).toEqual(
        headers.map(
          (_, index) => 1 + headers.slice(0, index).reduce((sum, rect) => sum + rect.width, 0),
        ),
      );
      expect(headers.reduce((sum, rect) => sum + rect.width, 0)).toBe(34);
      const firstRow = rects("gridcell").slice(0, headers.length);
      expect(firstRow.map((rect) => [rect.column, rect.width])).toEqual(
        headers.map((rect) => [rect.column, rect.width]),
      );
    });

    it("lays the table out right to left", async () => {
      await mount(h(I18nProvider, { locale: "ar-EG" }, sized()), {
        columns: 36,
        rows: 6,
      });
      const columns = rects("columnheader").map((rect) => rect.column);
      expect(columns).toEqual(columns.toSorted((a, b) => b - a));
      expect(new Set(columns).size).toBe(3);
    });
  });
});

const mountedRows = (view: Mounted): number => nodes(view, "row").length;

describe("Table in a Virtualizer", () => {
  afterEach(unmountAll);
  const people = Array.from({ length: 10_000 }, (_, index) => ({
    id: `r${index}`,
    name: `r${index}`,
  }));
  type Person = (typeof people)[number];
  const windowed = (extra: object = {}): ReactElement =>
    h(
      Virtualizer,
      null,
      h(
        Table,
        { "aria-label": "Rows", selectionMode: "multiple", ...extra },
        h(
          TableHeader,
          null,
          h(Column, { id: "name", isRowHeader: true }, "Name"),
          h(Column, { id: "id" }, "Id"),
        ),
        h(TableBody<Person>, {
          items: people,
          children: (item) =>
            h(Row, { id: item.id }, h(Cell, null, item.name), h(Cell, null, item.id.toUpperCase())),
        }),
      ),
    );
  const WINDOW = 1 + 10 * (1 + OVERSCAN_PAGES + LEAD_PAGES) + 3;

  it("mounts a bounded window of 10,000 rows, scrolls with the focus and keeps the header on top", async () => {
    const view = await mount(windowed({ selectionMode: "none" }), { columns: 30, rows: 10 });
    expect(lines(view)[1]).toContain("Name");
    expect(lines(view)[3]).toContain("r0");
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
    // The host focuses the first tab stop, the first row; Right enters its cells.
    expect(focusedText()).toBe("r0R0");
    await view.user.keyboard("{ArrowRight}");
    expect(focusedText()).toBe("r0");
    for (let step = 1; step <= 25; step += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedText()).toBe("r25");
    expect(lines(view).some((line) => line.replace("│", "").trim().startsWith("r25"))).toBe(true);
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
    expect(await focusAfter(view, "{Control>}{End}{/Control}")).toBe("R9999");
    expect(lines(view).at(-2)).toContain("R9999");
    expect(lines(view)[1]).toContain("Name");
    expect(rects("columnheader").every((rect) => rect.row === 1)).toBe(true);
    expect(await focusAfter(view, "{PageUp}")).toBe("R9992");
    expect(await focusAfter(view, "{Control>}{Home}{/Control}")).toBe("r0");
    expect(lines(view)[3]).toContain("r0");
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
  });

  it("keeps scrolling when the author's className replaces the defaults", async () => {
    const view = await mount(
      windowed({ selectionMode: "none", className: () => "h-full w-full" }),
      {
        columns: 30,
        rows: 10,
      },
    );
    await view.user.keyboard("{ArrowRight}");
    for (let step = 1; step <= 25; step += 1) await view.user.keyboard("{ArrowDown}");
    expect(focusedText()).toBe("r25");
    expect(lines(view).some((line) => line.startsWith("r25"))).toBe(true);
  });

  it("selects through the window and keeps the selection of rows that are not mounted", async () => {
    const log: Selection[] = [];
    const view = await mount(windowed({ onSelectionChange: (keys: Selection) => log.push(keys) }), {
      columns: 30,
      rows: 10,
    });
    await view.user.keyboard("{Space}{ArrowRight}");
    await view.user.keyboard("{Control>}{End}{/Control}{ArrowLeft}{ArrowLeft}");
    expect(focusedText()).toBe("[ ]");
    await view.user.keyboard("{Space}");
    expect(log.map(keysOf)).toEqual([["r0"], ["r0", "r9999"]]);
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
    await view.user.keyboard("{Control>}a{/Control}");
    expect(log.map(keysOf).at(-1)).toBe("all");
    expect(mountedRows(view)).toBeLessThanOrEqual(WINDOW);
  });
});

describe("a long table", () => {
  it("mounts 450 rows, whose pressable rows and cells outnumber the binding limit", async () => {
    const columns = ["a", "b", "c", "d", "e", "f"];
    const view = await mount(
      h(
        Table,
        { "aria-label": "Long", selectionMode: "single" },
        h(
          TableHeader,
          null,
          ...columns.map((id) => h(Column, { id, key: id, isRowHeader: id === "a" }, id)),
        ),
        h(
          TableBody,
          null,
          ...Array.from({ length: 450 }, (_, row) =>
            h(
              Row,
              { id: row, key: row },
              ...columns.map((id) => h(Cell, { key: id }, `${id}${row}`)),
            ),
          ),
        ),
      ),
    );
    expect(view.frame()).toContain("a0");
  });
});
