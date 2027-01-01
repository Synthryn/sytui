import { createElement as h, useState, type ReactElement } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { useDragAndDrop, type DropTarget } from "../../src/components/shared/dnd/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { names } from "./list-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const ORDER = ["Apple", "Banana", "Cherry", "Date"];

function moved(order: readonly string[], keys: ReadonlySet<Key>, target: DropTarget): string[] {
  if (target.type !== "item") return [...order];
  const rest = order.filter((name) => !keys.has(name));
  const at = rest.indexOf(String(target.key));
  return rest.toSpliced(
    at + (target.dropPosition === "after" ? 1 : 0),
    0,
    ...order.filter((name) => keys.has(name)),
  );
}

interface Log {
  targets: string[];
}

function useReorder(order: readonly string[], setOrder: (order: string[]) => void, log: Log) {
  return useDragAndDrop({
    getItems: (keys) =>
      order.filter((name) => keys.has(name)).map((name) => ({ "text/plain": name })),
    onReorder: (event) => {
      log.targets.push(`${event.target.dropPosition} ${String(event.target.key)}`);
      setOrder(moved(order, event.keys, event.target));
    },
  });
}

const live = (view: Mounted): string => {
  const { nodes, textualProjection } = view.accessibility();
  return textualProjection
    .filter((line) => nodes.some((node) => node.id === line.nodeId && node.role === "status"))
    .map((line) => line.text)
    .join(" ");
};
const labels = (view: Mounted): string[] => view.accessibility().nodes.map((node) => node.name);

function TreeDemo(props: { log: Log }): ReactElement {
  const [order, setOrder] = useState(ORDER);
  const { dragAndDropHooks } = useReorder(order, setOrder, props.log);
  return h(
    Tree,
    { "aria-label": "Fruit", dragAndDropHooks },
    ...order.map((name) =>
      h(
        TreeItem,
        { id: name, key: name, textValue: name },
        h(TreeItemContent, null, h(Button, { slot: "drag" }, "≡"), h("text", null, name)),
      ),
    ),
  );
}

function GridDemo(props: { log: Log }): ReactElement {
  const [order, setOrder] = useState(ORDER);
  const { dragAndDropHooks } = useReorder(order, setOrder, props.log);
  return h(
    GridList,
    { "aria-label": "Fruit", dragAndDropHooks },
    ...order.map((name) =>
      h(
        GridListItem,
        { id: name, key: name, textValue: name },
        h(Button, { slot: "drag" }, "≡"),
        h("text", null, name),
      ),
    ),
  );
}

function TableDemo(props: { log: Log }): ReactElement {
  const [order, setOrder] = useState(ORDER);
  const { dragAndDropHooks } = useReorder(order, setOrder, props.log);
  return h(
    Table,
    { "aria-label": "Fruit", dragAndDropHooks },
    h(
      TableHeader,
      null,
      h(Column, { id: "drag" }, ""),
      h(Column, { id: "name", isRowHeader: true }, "Name"),
    ),
    h(
      TableBody,
      null,
      ...order.map((name) =>
        h(
          Row,
          { id: name, key: name, textValue: name },
          h(Cell, null, h(Button, { slot: "drag" }, "≡")),
          h(Cell, null, name),
        ),
      ),
    ),
  );
}

const rowNames = (view: Mounted, role: string): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === role)
    .map((node) => node.name.replace("≡", "").trim());

describe("drag and drop in Tree, Table and windowed lists", () => {
  afterEach(unmountAll);

  it("reorders a Tree by pointer and by keyboard", async () => {
    const log: Log = { targets: [] };
    const view = await mount(h(TreeDemo, { log }), { columns: 30, rows: 10 });
    await view.user.pointer({ column: 3, row: 0, action: "down" });
    await view.user.pointer({ column: 3, row: 1, action: "move" });
    await view.user.pointer({ column: 3, row: 2, action: "move" });
    expect(labels(view)).toContain("Insert before Cherry");
    await view.user.pointer({ column: 3, row: 2, action: "up" });
    expect(rowNames(view, "treeitem")).toEqual(["Banana", "Apple", "Cherry", "Date"]);
    await view.user.keyboard("{Tab}{Enter}");
    expect(live(view)).toContain("Started dragging Apple.");
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(log.targets).toEqual(["before Cherry", "before Date"]);
    expect(rowNames(view, "treeitem")).toEqual(["Banana", "Cherry", "Apple", "Date"]);
  });

  it("reorders a GridList by pointer", async () => {
    const log: Log = { targets: [] };
    const view = await mount(h(GridDemo, { log }), { columns: 30, rows: 10 });
    await view.user.pointer({ column: 5, row: 3, action: "down" });
    await view.user.pointer({ column: 5, row: 2, action: "move" });
    await view.user.pointer({ column: 5, row: 1, action: "move" });
    expect(labels(view)).toContain("Insert before Banana");
    await view.user.pointer({ column: 5, row: 1, action: "up" });
    expect(rowNames(view, "row")).toEqual(["Apple", "Date", "Banana", "Cherry"]);
  });

  it("reorders a GridList by keyboard", async () => {
    const log: Log = { targets: [] };
    const view = await mount(h(GridDemo, { log }), { columns: 30, rows: 10 });
    await view.user.keyboard("{Tab}{Enter}");
    expect(live(view)).toContain("Started dragging Apple.");
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(log.targets).toEqual(["before Cherry"]);
    expect(rowNames(view, "row")).toEqual(["Banana", "Apple", "Cherry", "Date"]);
  });

  it("reorders a Table by pointer", async () => {
    const log: Log = { targets: [] };
    const view = await mount(h(TableDemo, { log }), { columns: 30, rows: 20 });
    // Row 0 is the border, rows 1 and 2 the header; each body row is two rows: Apple 3-4, Banana 5-6, Cherry 7-8.
    await view.user.pointer({ column: 8, row: 3, action: "down" });
    await view.user.pointer({ column: 8, row: 5, action: "move" });
    await view.user.pointer({ column: 8, row: 7, action: "move" });
    expect(labels(view)).toContain("Insert before Cherry");
    await view.user.pointer({ column: 8, row: 7, action: "up" });
    expect(rowNames(view, "row").slice(1)).toEqual(["Banana", "Apple", "Cherry", "Date"]);
  });

  it("reorders a Table by keyboard with Enter on its row", async () => {
    const log: Log = { targets: [] };
    const view = await mount(h(TableDemo, { log }), { columns: 30, rows: 10 });
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{Enter}");
    expect(live(view)).toContain("Started dragging Apple.");
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(log.targets).toEqual(["before Cherry"]);
    expect(rowNames(view, "row").slice(1)).toEqual(["Banana", "Apple", "Cherry", "Date"]);
  });

  it("cancels a drag on Escape in a Tree and on a release over nothing in a Table", async () => {
    const log: Log = { targets: [] };
    const tree = await mount(h(TreeDemo, { log }), { columns: 30, rows: 10 });
    await tree.user.keyboard("{Tab}{Enter}");
    await tree.user.keyboard("{ArrowDown}{Escape}");
    expect(live(tree)).toContain("Drag cancelled.");
    expect(rowNames(tree, "treeitem")).toEqual(ORDER);
    await unmountAll();
    const table = await mount(h(TableDemo, { log }), { columns: 30, rows: 24 });
    await table.user.pointer({ column: 8, row: 3, action: "down" });
    await table.user.pointer({ column: 8, row: 5, action: "move" });
    await table.user.pointer({ column: 8, row: 7, action: "move" });
    expect(labels(table)).toContain("Insert before Cherry");
    await table.user.pointer({ column: 8, row: 22, action: "move" });
    await table.user.pointer({ column: 8, row: 22, action: "up" });
    expect(rowNames(table, "row").slice(1)).toEqual(ORDER);
    expect(log.targets).toEqual([]);
  });

  it("shows the drop indicator in a windowed ListBox", async () => {
    const rows = Array.from({ length: 10_000 }, (_, index) => ({ id: `n${index}` }));
    const dropped: string[] = [];
    function Windowed(): ReactElement {
      const { dragAndDropHooks } = useDragAndDrop({
        getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
        onReorder: (event) =>
          dropped.push(`${event.target.dropPosition} ${String(event.target.key)}`),
      });
      return h(
        Virtualizer,
        null,
        h(ListBox<{ id: string }>, {
          "aria-label": "Rows",
          items: rows,
          dragAndDropHooks,
          children: (item) => h(ListBoxItem, { id: item.id }, item.id),
        }),
      );
    }
    const view = await mount(h(Windowed), { columns: 20, rows: 10 });
    await view.user.pointer({ column: 2, row: 0, action: "down" });
    await view.user.pointer({ column: 2, row: 2, action: "move" });
    await view.user.pointer({ column: 2, row: 4, action: "move" });
    expect(labels(view)).toContain("Insert before n4");
    expect(names(view, "option").slice(0, 6)).toEqual(["n0", "n1", "n2", "n3", "n4", "n5"]);
    // The wheel moves the rows under the resting pointer: the target follows.
    await view.user.scroll(view.getByText("n8"), 3);
    await view.user.advanceTime(0);
    expect(labels(view)).toContain("Insert before n7");
    await view.user.pointer({ column: 2, row: 4, action: "up" });
    expect(dropped).toEqual(["before n7"]);
  });
});

function Long({ log }: { log: string[] }): ReactElement {
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    onReorder: ({ target }) => log.push(`${target.dropPosition} ${String(target.key)}`),
  });
  return h(
    ListBox,
    { "aria-label": "Rows", dragAndDropHooks, className: "h-full w-full overflow-y-auto" },
    ...Array.from({ length: 60 }, (_, index) =>
      h(ListBoxItem, { id: `n${String(index)}`, key: index }, `n${String(index)}`),
    ),
  );
}

describe("drag and drop past the visible rows", () => {
  afterEach(unmountAll);

  it("shows the target of a keyboard drag, also after End, Home and a page", async () => {
    const log: string[] = [];
    const view = await mount(h(Long, { log }), { columns: 20, rows: 8 });
    await view.user.keyboard("{Tab}{Tab}{Alt+Enter}");
    await view.user.keyboard("{End}");
    view.getByText("n59");
    await view.user.keyboard("{Home}");
    view.getByText("n1");
    await view.user.keyboard("{PageDown}{PageDown}");
    await view.user.keyboard("{Enter}");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/^before n1[2-9]$/u);
  });

  it("scrolls on while the pointer is held at the edge", async () => {
    const view = await mount(h(Long, { log: [] }), { columns: 20, rows: 8 });
    await view.user.pointer({ column: 2, row: 0, action: "down" });
    await view.user.pointer({ column: 2, row: 2, action: "move" });
    await view.user.pointer({ column: 2, row: 7, action: "move" });
    await vi.waitFor(() => expect(view.frame()).toContain("n20"), { timeout: 3000 });
    await view.user.keyboard("{Escape}");
  });
});

const item = (name: string, ...children: ReactElement[]): ReactElement =>
  h(
    TreeItem,
    { id: name, key: name, textValue: name },
    h(TreeItemContent, null, h("text", null, name)),
    ...children,
  );

const drag = async (view: Mounted, from: string, to: string, column: number): Promise<void> => {
  const start = view.getByText(from);
  const end = view.getByText(to);
  await view.user.pointer({ column: Number(start.column), row: Number(start.row), action: "down" });
  await view.user.pointer({ column, row: Number(end.row), action: "move" });
  await view.user.pointer({ column, row: Number(end.row), action: "up" });
};

function Files({ drops }: { drops: string[] }): ReactElement {
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    onReorder: ({ target }) => drops.push(`${target.dropPosition} ${String(target.key)}`),
    onItemDrop: ({ target }) => drops.push(`${target.dropPosition} ${String(target.key)}`),
  });
  return h(
    Tree,
    { "aria-label": "Files", dragAndDropHooks, defaultExpandedKeys: ["dir"] },
    item("file"),
    item("dir", item("child")),
  );
}

describe("drag and drop onto one-row items", () => {
  afterEach(unmountAll);

  it("drops on an item, and inserts before it from its first columns", async () => {
    const drops: string[] = [];
    const view = await mount(h(Files, { drops }), { columns: 30, rows: 8 });
    await drag(view, "file", "dir", 10);
    await drag(view, "child", "file", 1);
    expect(drops).toEqual(["on dir", "before file"]);
  });

  it("never drops an item into itself", async () => {
    const drops: string[] = [];
    const view = await mount(h(Files, { drops }), { columns: 30, rows: 8 });
    await drag(view, "dir", "child", 10);
    expect(drops).toEqual([]);
  });

  it("counts the leading columns from the right in a right-to-left list", async () => {
    const drops: string[] = [];
    const view = await mount(h(I18nProvider, { locale: "he-IL" }, h(Files, { drops })), {
      columns: 30,
      rows: 8,
    });
    await drag(view, "file", "dir", 3);
    await drag(view, "child", "file", 28);
    expect(drops).toEqual(["on dir", "before file"]);
  });

  it("drops onto a two-row item past its leading columns", async () => {
    const drops: string[] = [];
    function Described(): ReactElement {
      const { dragAndDropHooks } = useDragAndDrop({
        getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
        onReorder: ({ target }) => drops.push(`${target.dropPosition} ${String(target.key)}`),
        onItemDrop: ({ target }) => drops.push(`${target.dropPosition} ${String(target.key)}`),
      });
      return h(
        ListBox,
        { "aria-label": "Files", dragAndDropHooks },
        ...["file", "dir", "log"].map((name) =>
          h(
            ListBoxItem,
            { id: name, key: name, textValue: name },
            h("view", { className: "flex flex-col" }, h("text", null, name), h("text", null, "-")),
          ),
        ),
      );
    }
    const view = await mount(h(Described), { columns: 30, rows: 8 });
    for (const [column, row] of [
      [10, 2],
      [10, 3],
      [1, 2],
      [1, 3],
    ] as const) {
      await view.user.pointer({ column: 2, row: 0, action: "down" });
      await view.user.pointer({ column, row, action: "move" });
      await view.user.pointer({ column, row, action: "up" });
    }
    expect(drops).toEqual(["on dir", "on dir", "before dir", "before log"]);
  });
});
