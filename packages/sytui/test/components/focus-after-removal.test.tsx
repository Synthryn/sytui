import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { mount, unmountAll } from "./support.ts";

function Rows(): ReactElement {
  const [rows, setRows] = useState(["a", "b", "c", "d"]);
  const [pressed, setPressed] = useState("");
  return h(
    "div",
    { className: "flex flex-col" },
    h(Button, { onPress: () => setPressed("top") }, "top"),
    ...rows.map((row) =>
      h(
        "div",
        { key: row, className: "flex flex-row gap-1" },
        h("span", null, row),
        h(
          Button,
          {
            onPress: () => {
              setPressed(row);
              setRows((left) => left.filter((other) => other !== row));
            },
          },
          `del ${row}`,
        ),
      ),
    ),
    h("span", null, `pressed ${pressed}`),
  );
}

function TableRows(): ReactElement {
  const [rows, setRows] = useState(["a", "b", "c", "d"]);
  const [pressed, setPressed] = useState("");
  return h(
    "div",
    { className: "flex flex-col" },
    h(Button, { onPress: () => setPressed("top") }, "top"),
    h(
      Table,
      { "aria-label": "Rows" },
      h(
        TableHeader,
        null,
        h(Column, { id: "name", isRowHeader: true }, "Name"),
        h(Column, { id: "action" }, "Action"),
      ),
      h(
        TableBody,
        null,
        ...rows.map((row) =>
          h(
            Row,
            { id: row, key: row },
            h(Cell, null, row),
            h(
              Cell,
              null,
              h(
                Button,
                {
                  onPress: () => {
                    setPressed(row);
                    setRows((left) => left.filter((other) => other !== row));
                  },
                },
                `del ${row}`,
              ),
            ),
          ),
        ),
      ),
    ),
    h("span", null, `pressed ${pressed}`),
  );
}

describe("removing the focused row with its own button", () => {
  afterEach(unmountAll);

  it("keeps the place: the next row's button, else the one before", async () => {
    const view = await mount(h(Rows), { columns: 30, rows: 12 });
    await view.user.press(view.getByRole("button", { name: "del b" }));
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("pressed c");
    // "d" is last: the focus goes back to "a".
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("pressed d");
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("pressed a");
  });

  it("keeps the place in a table, where the button stands in a cell", async () => {
    const view = await mount(h(TableRows), { columns: 40, rows: 16 });
    await view.user.press(view.getByRole("button", { name: "del b" }));
    await view.user.keyboard("{Enter}");
    view.getByText("pressed c");
    await view.user.keyboard("{Enter}");
    view.getByText("pressed d");
    await view.user.keyboard("{Enter}");
    expect(view.queryByText("pressed a")).not.toBeNull();
  });
});
