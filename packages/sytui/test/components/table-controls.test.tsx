import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { focusedText, mountList } from "./list-support.ts";
import { unmountAll } from "./support.ts";

const header = h(
  TableHeader,
  null,
  h(Column, { id: "name", isRowHeader: true }, "Name"),
  h(Column, { id: "act" }, "Act"),
);

describe("controls in table cells", () => {
  afterEach(unmountAll);

  it("keeps the table one Tab stop and reaches a cell's button with the arrows", async () => {
    const pressed: string[] = [];
    const row = (name: string) =>
      h(
        Row,
        { id: name },
        h(Cell, null, name),
        h(Cell, null, h(Button, { onPress: () => pressed.push(name) }, `go ${name}`)),
      );
    const { user } = await mountList(
      h(
        "div",
        null,
        h(Table, { "aria-label": "T" }, header, h(TableBody, null, row("ann"), row("bob"))),
        h(Button, null, "outside"),
      ),
    );
    await user.keyboard("{Tab}");
    await user.keyboard("{Tab}");
    await user.keyboard("{Tab}");
    expect(focusedText()).toBe("outside");
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    await user.keyboard("{ArrowRight}{ArrowRight}{Enter}");
    expect(pressed).toEqual(["ann"]);
  });

  it("lets Tab into the header of an empty table", async () => {
    const { user } = await mountList(
      h(Table, { "aria-label": "E" }, header, h(TableBody, null)),
    );
    await user.keyboard("{Tab}");
    await user.keyboard("{Tab}");
    expect(focusedText()).toBe("Name");
  });
});
