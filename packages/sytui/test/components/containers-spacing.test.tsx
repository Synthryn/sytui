import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Label } from "../../src/components/label/label.ts";
import { Text } from "../../src/components/text/text.ts";
import { Autocomplete } from "../../src/components/autocomplete/index.ts";
import { ComboBox } from "../../src/components/combo-box/index.ts";
import { Form } from "../../src/components/form/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { FIELD_STACK, FORM_STACK, POPUP_OFFSET } from "../../src/components/shared/spacing.ts";
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { boxes, boxOf, insideAndItems } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

const column = (...children: ReactElement[]): ReactElement =>
  h("div", { className: "flex-col w-[30ch]" }, ...children);

describe("containers own the edge", () => {
  afterEach(unmountAll);

  it("a list box item is as wide as the list box", async () => {
    await mount(
      column(
        h(
          ListBox,
          { "aria-label": "L" },
          h(ListBoxItem, { id: "a" }, "Apple"),
          h(ListBoxItem, { id: "b" }, "Banana"),
        ),
      ),
    );
    const { inside, items } = insideAndItems("listbox", "option");
    expect(items).toEqual([inside, inside]);
  });

  it("a menu item is as wide as the menu", async () => {
    await mount(
      column(
        h(
          Menu,
          { "aria-label": "M" },
          h(MenuItem, { id: "a" }, "Rename"),
          h(MenuItem, { id: "b" }, "Delete"),
        ),
      ),
    );
    const { inside, items } = insideAndItems("menu", "menuitem");
    expect(items).toEqual([inside, inside]);
  });

  it("the header and rows of a table span the inside of its border", async () => {
    await mount(
      column(
        h(
          Table,
          { "aria-label": "T" },
          h(
            TableHeader,
            null,
            h(Column, { id: "n", isRowHeader: true }, "Name"),
            h(Column, { id: "a" }, "Age"),
          ),
          h(
            TableBody,
            null,
            h(Row, { id: "1" }, h(Cell, null, "Ann"), h(Cell, null, "31")),
            h(Row, { id: "2" }, h(Cell, null, "Bob"), h(Cell, null, "42")),
          ),
        ),
      ),
    );
    const { inside, items } = insideAndItems("grid", "row", 1);
    expect(items).toEqual([inside, inside, inside]);
  });

  it("a grid list row spans the inside of the list's border", async () => {
    await mount(
      column(
        h(
          GridList,
          { "aria-label": "G" },
          h(GridListItem, { id: "a" }, "Alpha"),
          h(GridListItem, { id: "b" }, "Beta"),
        ),
      ),
    );
    const { inside, items } = insideAndItems("grid", "row", 1);
    expect(items).toEqual([inside, inside]);
  });
});

describe("spacing scale", () => {
  afterEach(unmountAll);

  it("names the gaps, none inside a field and a row between fields", () => {
    expect(FIELD_STACK).not.toContain("gap-");
    expect(FORM_STACK).toContain("gap-[16px]");
    expect(POPUP_OFFSET).toBe(1);
  });

  it("a field stacks its label, control and description with no gap rows", async () => {
    const view = await mount(
      column(
        h(
          TextField,
          null,
          h(Label, null, "Email"),
          h(Input, { defaultValue: "ann" }),
          h(Text, { slot: "description" }, "We never share it"),
        ),
      ),
    );
    // Rows: label 0, three-row box 1-3, description 4.
    expect(view.getByText("Email").row).toBe(0);
    expect(view.getByText("We never share it").row).toBe(4);
  });

  it("a form separates fields from each other and from its button", async () => {
    const view = await mount(
      column(
        h(
          Form,
          null,
          h(TextField, null, h(Label, null, "Email"), h(Input, { defaultValue: "ann" })),
          h(TextField, null, h(Label, null, "Password"), h(Input, { defaultValue: "pw" })),
          h(Button, null, "Sign in"),
        ),
      ),
    );
    // Each field is a label and a three-row box (4 rows); one row between children.
    expect(view.getByText("Email").row).toBe(0);
    expect(view.getByText("Password").row).toBe(5);
    expect(boxOf("button").row).toBe(10);
  });

  it("an autocomplete leaves a row between its input and its list", async () => {
    const view = await mount(
      column(
        h(
          Autocomplete,
          null,
          h(SearchField, { "aria-label": "Find" }, h(Input, { defaultValue: "q" })),
          h(ListBox, { "aria-label": "Results" }, h(ListBoxItem, { id: "a" }, "Apple")),
        ),
      ),
    );
    // Search box rows 0-2, a gap row, the list at row 4 (the item text is on its first row).
    expect(view.getByText("Apple").row).toBe(4);
  });

  it("a combo box popup starts a row below the field", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex-col w-[40ch]" },
        h(
          ComboBox,
          null,
          h(Label, null, "Fruit"),
          h("div", { className: "flex", role: "group" }, h(Input, { className: "w-20" })),
          h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple"))),
        ),
      ),
      { columns: 60, rows: 20 },
    );
    await view.user.type("a");
    const group = boxOf("group");
    // The popover's one-cell border sits above the list.
    expect(boxOf("listbox").row - 1).toBe(group.row + group.height + POPUP_OFFSET);
  });

  it("a table row is three rows tall; its text, button and checkbox are one row tall on its middle row", async () => {
    const view = await mount(
      column(
        h(
          Table,
          { "aria-label": "Files", selectionMode: "multiple" },
          h(
            TableHeader,
            null,
            h(Column, { id: "name", isRowHeader: true }, "Name"),
            h(Column, { id: "actions", width: 12 }, "Actions"),
          ),
          h(
            TableBody,
            null,
            h(
              Row,
              { id: "notes" },
              h(Cell, null, "Notes"),
              h(Cell, null, h(Button, { variant: "secondary" }, "Share")),
            ),
          ),
        ),
      ),
    );
    const [row] = boxes("row").slice(1);
    const [button] = boxes("button");
    const middle = Number(row?.row) + 1;
    expect(row?.height).toBe(3);
    expect(button).toMatchObject({ row: middle, height: 1 });
    expect(view.getByText("Notes").row).toBe(middle);
    const [checkbox] = boxes("checkbox").slice(1);
    expect(checkbox?.row).toBe(middle);
  });

  it("a grid list row and a tree row stay one row tall, the height the virtualizer windows by", async () => {
    await mount(
      column(
        h(
          GridList,
          { "aria-label": "Notes" },
          h(GridListItem, { id: "a" }, "Alpha"),
          h(GridListItem, { id: "b" }, "Beta"),
        ),
        h(
          Tree,
          { "aria-label": "Files" },
          h(TreeItem, { id: "x", textValue: "X" }, h(TreeItemContent, null, "X")),
          h(TreeItem, { id: "y", textValue: "Y" }, h(TreeItemContent, null, "Y")),
        ),
      ),
    );
    const rows = [...boxes("row"), ...boxes("treeitem")];
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.height)).toEqual([1, 1, 1, 1]);
  });
});
