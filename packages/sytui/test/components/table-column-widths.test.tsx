import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { mount, unmountAll } from "./support.ts";

function people(
  headers: readonly string[],
  values: readonly string[],
  sorted?: string,
): ReactElement {
  return h(
    "view",
    { className: "flex flex-row" },
    h(
      Table,
      {
        "aria-label": "People",
        ...(sorted === undefined
          ? {}
          : { sortDescriptor: { column: sorted, direction: "ascending" as const } }),
      },
      h(
        TableHeader,
        null,
        ...headers.map((name, index) =>
          h(
            Column,
            { id: name, key: name, isRowHeader: index === 0, allowsSorting: sorted !== undefined },
            name,
          ),
        ),
      ),
      h(
        TableBody,
        null,
        h(Row, { id: "a" }, ...values.map((value) => h(Cell, { key: value }, value))),
      ),
    ),
    // Takes what the table leaves.
    h("view", { className: "flex-1" }),
  );
}

describe("the width of a table in a row", () => {
  afterEach(unmountAll);

  it("comes from its values", async () => {
    const view = await mount(people(["Name", "Email"], ["Alexander", "alexander@example.com"]), {
      columns: 80,
      rows: 10,
    });
    expect(view.frame()).toContain("alexander@example.com");
    expect(view.frame()).toContain("Alexander ");
  });

  it("counts wide letters by their cells and keeps room for the sort arrow", async () => {
    const view = await mount(people(["住所", "Name"], ["a", "b"], "Name"), {
      columns: 80,
      rows: 10,
    });
    expect(view.frame()).toContain("住所");
    expect(view.frame()).toContain("Name ▲");
  });
});
