import { createElement as h, type ReactElement } from "react";
import { CalendarDate, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import {
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
} from "../../src/components/calendar/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { ColorSlider } from "../../src/components/color-slider/index.ts";
import { ColorThumb } from "../../src/components/color-thumb/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { Heading } from "../../src/components/heading/heading.ts";
import { Link } from "../../src/components/link/index.ts";
import { Menu, MenuItem, MenuTrigger } from "../../src/components/menu/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
import { Switch } from "../../src/components/switch/index.ts";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/tabs/index.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const COLUMNS = 40;
const ROWS = 16;

const lead = h("view", { key: "lead", id: "lead", focusable: true }, h("text", null, "lead"));

/** Every painted cell below the lead row, so the lead losing focus is not what changed. */
function paint(view: Mounted): string {
  const cells: unknown[] = [];
  for (let row = 1; row < ROWS; row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) cells.push(view.cellAt(row, column));
  }
  return JSON.stringify(cells);
}

async function mounted(control: ReactElement): Promise<Mounted> {
  return mount(h("view", { className: "flex flex-col" }, lead, control), {
    columns: COLUMNS,
    rows: ROWS,
    painted: true,
  });
}

const treeItem = (id: string, label: string): ReactElement =>
  h(TreeItem, { id, key: id, textValue: label }, h(TreeItemContent, null, label));

const FAMILIES: readonly (readonly [string, ReactElement])[] = [
  ["Button", h(Button, { key: "c" }, "Save")],
  ["ToggleButton", h(ToggleButton, { key: "c" }, "Pin")],
  ["Link", h(Link, { key: "c" }, "Docs")],
  ["Checkbox", h(Checkbox, { key: "c" }, "Agree")],
  ["Switch", h(Switch, { key: "c" }, "Wifi")],
  [
    "RadioGroup",
    h(
      RadioGroup,
      { key: "c", "aria-label": "Size" },
      h(Radio, { value: "s" }, "Small"),
      h(Radio, { value: "l" }, "Large"),
    ),
  ],
  [
    "Slider",
    h(
      Slider,
      { key: "c", "aria-label": "Volume", defaultValue: 30 },
      h(SliderTrack, null, h(SliderThumb, null)),
    ),
  ],
  [
    "Tabs",
    h(
      Tabs,
      { key: "c" },
      h(TabList, { "aria-label": "Views" }, h(Tab, { id: "a" }, "One"), h(Tab, { id: "b" }, "Two")),
      h(TabPanel, { id: "a" }, "first"),
      h(TabPanel, { id: "b" }, "second"),
    ),
  ],
  [
    "TagGroup",
    h(
      TagGroup,
      { key: "c", "aria-label": "Labels" },
      h(TagList, null, h(Tag, { id: "x" }, "Red"), h(Tag, { id: "y" }, "Blue")),
    ),
  ],
  [
    "GridList",
    h(
      GridList,
      { key: "c", "aria-label": "Files" },
      h(GridListItem, { id: "a" }, "Alpha"),
      h(GridListItem, { id: "b" }, "Beta"),
    ),
  ],
  [
    "Tree",
    h(
      Tree,
      { key: "c", "aria-label": "Files" },
      treeItem("docs", "Docs"),
      treeItem("media", "Media"),
    ),
  ],
  [
    "Table",
    h(
      Table,
      { key: "c", "aria-label": "People", selectionMode: "single" },
      h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
      h(
        TableBody,
        null,
        h(Row, { id: "ada" }, h(Cell, null, "Ada")),
        h(Row, { id: "bob" }, h(Cell, null, "Bob")),
      ),
    ),
  ],
  [
    "ColorSlider",
    h(
      ColorSlider,
      { key: "c", channel: "hue", defaultValue: "hsl(120, 100%, 50%)" },
      h(SliderTrack, null, h(ColorThumb)),
    ),
  ],
  [
    "ListBox",
    h(
      ListBox,
      { key: "c", "aria-label": "Fruit" },
      h(ListBoxItem, { id: "a" }, "Apple"),
      h(ListBoxItem, { id: "b" }, "Banana"),
    ),
  ],
];

describe("keyboard focus is painted", () => {
  afterEach(unmountAll);

  it.each(FAMILIES)("Tab onto a %s changes the cells it paints", async (_name, control) => {
    const view = await mounted(control);
    const before = paint(view);
    await view.user.keyboard("{Tab}{Tab}");
    expect(paint(view)).not.toBe(before);
  });

  it("each arrow step inside a ListBox repaints, so the focused item is never invisible", async () => {
    const view = await mounted(
      h(
        ListBox,
        { "aria-label": "Fruit" },
        h(ListBoxItem, { id: "a" }, "Apple"),
        h(ListBoxItem, { id: "b" }, "Banana"),
        h(ListBoxItem, { id: "c" }, "Cherry"),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    const first = paint(view);
    await view.user.keyboard("{ArrowDown}");
    const second = paint(view);
    await view.user.keyboard("{ArrowDown}");
    const third = paint(view);
    expect(new Set([first, second, third]).size).toBe(3);
  });

  it("each arrow step across Calendar dates repaints", async () => {
    const view = await mounted(
      h(
        Calendar<DateValue>,
        { "aria-label": "Date", defaultValue: new CalendarDate(2026, 6, 10) },
        h(
          "view",
          { className: "flex gap-4" },
          h(Button, { slot: "previous", size: "small" }, "<"),
          h(Heading),
          h(Button, { slot: "next", size: "small" }, ">"),
        ),
        h(
          CalendarGrid,
          null,
          h(CalendarGridHeader, { children: (day: string) => h(CalendarHeaderCell, null, day) }),
          h(CalendarGridBody, { children: (date: CalendarDate) => h(CalendarCell, { date }) }),
        ),
      ),
    );
    // Past the previous and next buttons, onto the focused date.
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
    const first = paint(view);
    await view.user.keyboard("{ArrowRight}");
    const second = paint(view);
    await view.user.keyboard("{ArrowDown}");
    const third = paint(view);
    expect(new Set([first, second, third]).size).toBe(3);
  });

  it("each arrow step inside an open Menu repaints", async () => {
    const view = await mounted(
      h(
        MenuTrigger,
        null,
        h(Button, null, "Actions"),
        h(
          Popover,
          null,
          h(
            Menu,
            { "aria-label": "Actions" },
            h(MenuItem, { id: "cut" }, "Cut"),
            h(MenuItem, { id: "copy" }, "Copy"),
            h(MenuItem, { id: "paste" }, "Paste"),
          ),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    const first = paint(view);
    await view.user.keyboard("{ArrowDown}");
    const second = paint(view);
    await view.user.keyboard("{ArrowDown}");
    const third = paint(view);
    expect(new Set([first, second, third]).size).toBe(3);
  });
});
