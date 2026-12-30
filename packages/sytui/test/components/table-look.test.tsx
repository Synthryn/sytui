import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table, type TableSize } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { mount, unmountAll } from "./support.ts";

const table = (className: string | undefined, size: TableSize) =>
  h(
    Table,
    { "aria-label": "T", size, ...(className === undefined ? {} : { className }) },
    h(
      TableHeader,
      null,
      h(Column, { id: "name", isRowHeader: true }, "Name"),
      h(Column, { id: "val" }, "Value"),
    ),
    h(
      TableBody,
      null,
      ...Array.from({ length: 20 }, (_, index) =>
        h(
          Row,
          { id: String(index) },
          h(Cell, null, `row number ${String(index)}`),
          h(Cell, null, "X"),
        ),
      ),
    ),
  );

const lineWith = (frame: string, word: string): string =>
  frame.split("\n").find((line) => line.includes(word)) ?? "";

describe("a Table that scrolls by its own classes", () => {
  afterEach(unmountAll);

  it.each(["small", "default", "large"] as const)(
    "keeps its %s rows from showing through the header",
    async (size) => {
      const { user, frame, getByText } = await mount(table("h-[8lh] overflow-auto", size), {
        columns: 40,
      });
      const atRest = lineWith(frame(), "Name");
      for (let step = 0; step < 6; step += 1) {
        await user.scroll(getByText("Name"), 1);
        expect(lineWith(frame(), "Name")).toBe(atRest);
      }
    },
  );
});
