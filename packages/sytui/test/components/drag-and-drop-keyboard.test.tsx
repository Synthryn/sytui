import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { useDragAndDrop } from "../../src/components/shared/dnd/index.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const ROWS = Array.from({ length: 60 }, (_, index) => ({ id: `n${String(index)}` }));

type Kind = "ListBox" | "Tree" | "Table";

function Demo(props: { kind: Kind; windowed: boolean; log: string[] }): ReactElement {
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    onReorder: ({ target }) => props.log.push(`${target.dropPosition} ${String(target.key)}`),
  });
  const className = props.windowed ? undefined : "h-full w-full overflow-y-auto";
  const shared = { "aria-label": "Rows", dragAndDropHooks, ...(className ? { className } : {}) };
  let list: ReactNode;
  if (props.kind === "ListBox") {
    list = h(
      ListBox,
      shared,
      ...ROWS.map(({ id }) => h(ListBoxItem, { id, key: id }, id)),
    );
  } else if (props.kind === "Tree") {
    list = h(
      Tree,
      shared,
      ...ROWS.map(({ id }) =>
        h(TreeItem, { id, key: id, textValue: id }, h(TreeItemContent, null, h("text", null, id))),
      ),
    );
  } else {
    list = h(
      Table,
      shared,
      h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
      h(
        TableBody,
        null,
        ...ROWS.map(({ id }) => h(Row, { id, key: id, textValue: id }, h(Cell, null, id))),
      ),
    );
  }
  return props.windowed ? h(Virtualizer, null, list) : (list as ReactElement);
}

/** The drop line is drawn, and the row it is at shows next to it. */
function expectLineAt(view: Mounted, row: string): void {
  const lines = view
    .frame()
    .split("\n")
    .filter((line) => !/^[├╭╰]/u.test(line));
  const marks = lines.flatMap((line, index) => (/━{4}/u.test(line) ? [index] : []));
  expect(marks, view.frame()).toHaveLength(1);
  const mark = marks[0] ?? 0;
  const word = new RegExp(`\\b${row}\\b`, "u");
  expect([lines[mark - 1], lines[mark + 1]].join(" "), view.frame()).toMatch(word);
}

describe("a keyboard drag scrolls to its target", () => {
  afterEach(unmountAll);

  for (const kind of ["ListBox", "Tree", "Table"] as const) {
    for (const windowed of [false, true]) {
      it(`${windowed ? "windowed" : "plain"} ${kind}: End, Home and the arrows`, async () => {
        const log: string[] = [];
        const view = await mount(h(Demo, { kind, windowed, log }), { columns: 24, rows: 12 });
        await view.user.keyboard(kind === "Table" ? "{Tab}{Tab}" : "{Tab}{Tab}");
        await view.user.keyboard("{Alt+Enter}");
        await view.user.keyboard("{End}");
        expectLineAt(view, "n59");
        await view.user.keyboard("{Home}");
        expectLineAt(view, "n1");
        for (let step = 0; step < 20; step += 1) await view.user.keyboard("{ArrowDown}");
        expectLineAt(view, "n21");
        for (let step = 0; step < 12; step += 1) await view.user.keyboard("{ArrowUp}");
        expectLineAt(view, "n9");
        await view.user.keyboard("{End}{Enter}");
        expect(log).toEqual(["after n59"]);
      });
    }
  }

  it("enters another list at the rows it shows, without scrolling it back to the top", async () => {
    const log: string[] = [];
    function Pair(): ReactElement {
      const from = useDragAndDrop({
        getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
      });
      const to = useDragAndDrop({
        onInsert: ({ target }) => log.push(`${target.dropPosition} ${String(target.key)}`),
      });
      return h(
        "view",
        { className: "flex flex-row h-full gap-1" },
        h(
          ListBox,
          { "aria-label": "From", className: "w-[96px]", ...from },
          h(ListBoxItem, { id: "one" }, "one"),
        ),
        h(
          ListBox,
          { "aria-label": "Rows", className: "w-[96px] h-full overflow-y-auto", ...to },
          ...ROWS.map(({ id }) => h(ListBoxItem, { id, key: id }, id)),
        ),
      );
    }
    const view = await mount(h(Pair), { columns: 30, rows: 8 });
    await view.user.scroll(view.getByText("n3"), 20);
    await view.user.advanceTime(0);
    view.getByText("n24");
    await view.user.keyboard("{Tab}{Enter}{Tab}{Enter}");
    expect(log[0]).toMatch(/^before n2\d$/u);
  });

  it("pages by the rows shown, not by the drop targets", async () => {
    const log: string[] = [];
    function Both(): ReactElement {
      const { dragAndDropHooks } = useDragAndDrop({
        getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
        onReorder: ({ target }) => log.push(`${target.dropPosition} ${String(target.key)}`),
        onItemDrop: ({ target }) => log.push(`${target.dropPosition} ${String(target.key)}`),
      });
      return h(
        ListBox,
        { "aria-label": "Rows", dragAndDropHooks, className: "h-full overflow-y-auto" },
        ...ROWS.map(({ id }) => h(ListBoxItem, { id, key: id }, id)),
      );
    }
    const view = await mount(h(Both), { columns: 24, rows: 8 });
    await view.user.keyboard("{Tab}{Tab}{Alt+Enter}");
    // The drag starts before n1; eight rows show, and the drop line takes none of the count.
    await view.user.keyboard("{PageDown}{PageDown}{PageUp}{Enter}");
    expect(log).toEqual(["before n9"]);
  });
});
