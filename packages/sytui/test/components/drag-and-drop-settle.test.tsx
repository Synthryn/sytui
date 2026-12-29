import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { useDragAndDrop } from "../../src/components/shared/dnd/index.ts";
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { mount, unmountAll } from "./support.ts";

type Kind = "row ListBox" | "column ListBox" | "GridList" | "Tree" | "Table";

const NAMES = Array.from({ length: 40 }, (_, index) => `n${String(index)}`);

function Long({ kind, dropped }: { kind: Kind; dropped: string[] }): ReactElement {
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    onReorder: ({ target }) => dropped.push(`${target.dropPosition} ${String(target.key)}`),
  });
  const list = { "aria-label": "Rows", dragAndDropHooks, className: "h-full w-full overflow-auto" };
  if (kind === "row ListBox" || kind === "column ListBox") {
    return h(
      ListBox,
      { ...list, orientation: kind === "row ListBox" ? "horizontal" : "vertical" },
      ...NAMES.map((name) => h(ListBoxItem, { id: name, key: name }, name)),
    );
  }
  if (kind === "GridList") {
    return h(
      GridList,
      list,
      ...NAMES.map((name) => h(GridListItem, { id: name, key: name }, name)),
    );
  }
  if (kind === "Tree") {
    return h(
      Tree,
      list,
      ...NAMES.map((name) =>
        h(
          TreeItem,
          { id: name, key: name, textValue: name },
          h(TreeItemContent, null, h("text", null, name)),
        ),
      ),
    );
  }
  return h(
    Table,
    list,
    h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
    h(
      TableBody,
      null,
      ...NAMES.map((name) => h(Row, { id: name, key: name }, h(Cell, null, name))),
    ),
  );
}

describe("drag and drop over a list that overflows", () => {
  afterEach(unmountAll);

  it.each<[Kind, number, number]>([
    ["row ListBox", 15, 0],
    ["column ListBox", 4, 3],
    ["GridList", 4, 3],
    ["Tree", 4, 3],
    ["Table", 4, 4],
  ])("settles on one target and drops there: %s", async (kind, column, row) => {
    const dropped: string[] = [];
    const view = await mount(h(Long, { kind, dropped }), { columns: 30, rows: 8 });
    const first = view.getByText("n0");
    const from = { column: Number(first.column), row: Number(first.row) };
    await view.user.pointer({ ...from, action: "down" });
    await view.user.pointer({ column, row, action: "move" });
    await view.user.pointer({ column, row, action: "up" });
    expect(dropped).toHaveLength(1);
  });
});
