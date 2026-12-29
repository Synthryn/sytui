import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { ComboBox } from "../../src/components/combo-box/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem, MenuTrigger } from "../../src/components/menu/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { Virtualizer } from "../../src/components/shared/virtualizer/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const NAMES = Array.from({ length: 20 }, (_, index) => `item ${String(index)}`);
const items = <Props extends object>(
  Item: (props: Props) => ReactElement | null,
  of: (name: string) => Props,
): ReactElement[] => NAMES.map((name) => h(Item, { ...of(name), key: name }));

const listed = (name: string) => ({ id: name, children: name });
const scroller = (child: ReactNode): ReactElement =>
  h("div", { className: "overflow-y-auto flex flex-col", style: { maxHeight: "6rem" } }, child);
const popup = (list: ReactElement): ReactElement => h(Popover, null, scroller(list));

/** Each collection with the focus on an item, inside a box that scrolls. */
const COLLECTIONS: readonly (readonly [string, () => ReactElement, string[]])[] = [
  [
    "a Menu in a Popover",
    () =>
      h(
        MenuTrigger,
        null,
        h(Button, null, "open"),
        popup(h(Menu, { "aria-label": "m" }, ...items(MenuItem, listed))),
      ),
    ["{Tab}", "{Enter}"],
  ],
  [
    "a ListBox",
    () =>
      scroller(
        h(ListBox, { "aria-label": "l", autoFocus: "first" }, ...items(ListBoxItem, listed)),
      ),
    [],
  ],
  [
    "a Tree",
    () =>
      scroller(
        h(
          Tree,
          { "aria-label": "t", autoFocus: "first" },
          ...items(TreeItem, (name) => ({
            id: name,
            textValue: name,
            children: h(TreeItemContent, null, name),
          })),
        ),
      ),
    [],
  ],
  [
    "a GridList",
    () =>
      scroller(
        h(GridList, { "aria-label": "g", autoFocus: "first" }, ...items(GridListItem, listed)),
      ),
    [],
  ],
  [
    "a Table",
    () =>
      scroller(
        h(
          Table,
          { "aria-label": "t" },
          h(TableHeader, null, h(Column, { isRowHeader: true }, "name")),
          h(
            TableBody,
            null,
            ...items(Row, (name) => ({ id: name, children: h(Cell, null, name) })),
          ),
        ),
      ),
    ["{Tab}", "{ArrowDown}"],
  ],
  [
    "a Select",
    () =>
      h(
        Select,
        { "aria-label": "s" },
        h(Button, null, h(SelectValue)),
        popup(h(ListBox, null, ...items(ListBoxItem, listed))),
      ),
    ["{Tab}", "{Enter}"],
  ],
  [
    "a ComboBox",
    () =>
      h(
        ComboBox,
        { "aria-label": "c" },
        h(Input),
        popup(h(ListBox, null, ...items(ListBoxItem, listed))),
      ),
    ["{Tab}", "{ArrowDown}"],
  ],
];

describe("a list that was rendered again", () => {
  afterEach(unmountAll);

  it.each(COLLECTIONS)("keeps what the wheel scrolled to in %s", async (_name, list, open) => {
    const view = await mount(h("div", null, list()), { columns: 60, rows: 30 });
    for (const keys of open) await view.user.keyboard(keys);
    await view.rerender(h("div", null, list()));
    await view.user.scroll(view.getByText("item 1"), 3);
    expect(view.frame()).not.toMatch(/item 0\b/u);
  });
});

/** Two rows each, so the last one in view is cut in half. */
const TALL = NAMES.map((name) =>
  h("div", { className: "flex flex-col" }, h("span", null, name), h("span", null, "more")),
);

const firstRow = (view: Mounted): string => view.frame().split("\n")[0]?.trim() ?? "";

describe("the pointer over a half-visible row", () => {
  afterEach(unmountAll);

  it.each([
    [
      "a Menu",
      h(
        Menu,
        { "aria-label": "m" },
        ...TALL.map((body, index) => h(MenuItem, { key: index }, body)),
      ),
    ],
    [
      "a ListBox",
      h(
        ListBox,
        { "aria-label": "l", shouldFocusOnHover: true },
        ...TALL.map((body, index) => h(ListBoxItem, { key: index, textValue: "x" }, body)),
      ),
    ],
  ])("focuses it and scrolls nothing in %s", async (_name, list) => {
    const view = await mount(
      h("div", { className: "overflow-y-auto flex flex-col", style: { height: "5lh" } }, list),
      { columns: 40, rows: 12 },
    );
    await view.user.hover(view.getByText("item 2"));
    expect(view.focused()?.text).toContain("item 2");
    expect(firstRow(view)).toContain("item 0");
  });

  it("scrolls nothing in a windowed ListBox", async () => {
    const view = await mount(
      h(
        Virtualizer,
        { layoutOptions: { rowHeight: 2 } },
        h(
          ListBox,
          {
            "aria-label": "l",
            shouldFocusOnHover: true,
            className: "overflow-y-auto flex flex-col",
            style: { height: "5lh" },
          },
          ...TALL.map((body, index) => h(ListBoxItem, { key: index, textValue: "x" }, body)),
        ),
      ),
      { columns: 40, rows: 12 },
    );
    await view.user.hover(view.getByText("item 2"));
    expect(view.focused()?.text).toContain("item 2");
    expect(firstRow(view)).toContain("item 0");
  });
});
