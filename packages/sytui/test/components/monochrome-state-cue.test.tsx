import { createElement as h, type ReactElement } from "react";
import { CalendarDate, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import {
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
} from "../../src/components/calendar/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
import { Switch } from "../../src/components/switch/index.ts";
import { Tab, TabList, Tabs } from "../../src/components/tabs/index.ts";
import { Cell } from "../../src/components/table/cell.ts";
import { Column } from "../../src/components/table/column.ts";
import { Row } from "../../src/components/table/row.ts";
import { Table } from "../../src/components/table/table.ts";
import { TableBody } from "../../src/components/table/table-body.ts";
import { TableHeader } from "../../src/components/table/table-header.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { ToggleButtonGroup } from "../../src/components/toggle-button-group/index.ts";
import { Input } from "../../src/components/text-field/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { mountList } from "./list-support.ts";
import { unmountAll } from "./support.ts";

const OPTIONS = {
  styleEnvironment: { noColor: true, colorDepth: "monochrome" },
  painted: true,
  columns: 60,
  rows: 24,
} as const;

const tabs = (selected: string): ReactElement =>
  h(
    Tabs,
    { defaultSelectedKey: selected },
    h(
      TabList,
      { "aria-label": "Letters" },
      h(Tab, { id: "a" }, "Alpha"),
      h(Tab, { id: "b" }, "Beta"),
    ),
  );

const radios = (value: string): ReactElement =>
  h(
    RadioGroup,
    { "aria-label": "Letters", defaultValue: value },
    h(Radio, { value: "a" }, "Alpha"),
    h(Radio, { value: "b" }, "Beta"),
  );

const list = (selected: string[]): ReactElement =>
  h(
    ListBox,
    { "aria-label": "Fruit", selectionMode: "single", defaultSelectedKeys: selected },
    h(ListBoxItem, { id: "a" }, "Alpha"),
    h(ListBoxItem, { id: "b" }, "Beta"),
  );

const grid = (selected: string[]): ReactElement =>
  h(
    GridList,
    { "aria-label": "Fruit", selectionMode: "single", defaultSelectedKeys: selected },
    h(GridListItem, { id: "a", textValue: "Alpha" }, h("text", null, "Alpha")),
    h(GridListItem, { id: "b", textValue: "Beta" }, h("text", null, "Beta")),
  );

const tree = (selected: string[]): ReactElement =>
  h(
    Tree,
    { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: selected },
    h(TreeItem, { id: "a", textValue: "Alpha" }, h(TreeItemContent, null, "Alpha")),
    h(TreeItem, { id: "b", textValue: "Beta" }, h(TreeItemContent, null, "Beta")),
  );

const table = (selected: string[]): ReactElement =>
  h(
    Table,
    { "aria-label": "People", selectionMode: "single", defaultSelectedKeys: selected },
    h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
    h(
      TableBody,
      null,
      h(Row, { id: "a" }, h(Cell, null, "Alpha")),
      h(Row, { id: "b" }, h(Cell, null, "Beta")),
    ),
  );

const select = (key: string | undefined): ReactElement =>
  h(
    Select,
    { "aria-label": "Fruit", ...(key === undefined ? {} : { defaultSelectedKey: key }) },
    h(Button, null, h(SelectValue)),
    h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "a" }, "Same"))),
  );

const calendar = (day: number): ReactElement =>
  h(
    Calendar<DateValue>,
    { "aria-label": "Date", defaultValue: new CalendarDate(2026, 6, day) },
    h(
      CalendarGrid,
      null,
      h(CalendarGridBody, {
        children: (date: CalendarDate) =>
          h(CalendarCell, { date, children: ({ formattedDate }) => formattedDate }),
      }),
    ),
  );

const group = (selected: string[]): ReactElement =>
  h(
    ToggleButtonGroup,
    { "aria-label": "Style", defaultSelectedKeys: selected },
    h(ToggleButton, { id: "a" }, "Alpha"),
    h(ToggleButton, { id: "b" }, "Beta"),
  );

/** [name, label painted in both, unselected, selected]; the label's cell is never the focused one. */
const CASES: readonly (readonly [string, string, ReactElement, ReactElement])[] = [
  ["Tab", "Beta", tabs("a"), tabs("b")],
  ["Radio", "Beta", radios("a"), radios("b")],
  [
    "Checkbox",
    "Accept",
    h(Checkbox, null, "Accept"),
    h(Checkbox, { defaultSelected: true }, "Accept"),
  ],
  [
    "Checkbox indeterminate",
    "Accept",
    h(Checkbox, null, "Accept"),
    h(Checkbox, { isIndeterminate: true }, "Accept"),
  ],
  ["Switch", "Wi-Fi", h(Switch, null, "Wi-Fi"), h(Switch, { defaultSelected: true }, "Wi-Fi")],
  ["ListBox item", "Beta", list([]), list(["b"])],
  ["GridList item", "Beta", grid([]), grid(["b"])],
  ["Tree item", "Beta", tree([]), tree(["b"])],
  ["Table row", "Beta", table([]), table(["b"])],
  ["Select value", "[", select(undefined), select("a")],
  ["Calendar date", "10", calendar(20), calendar(10)],
  ["ToggleButtonGroup toggle", "Beta", group([]), group(["b"])],
];

const THUMB = h(
  Slider,
  { "aria-label": "Volume", defaultValue: 30 },
  h(SliderTrack, null, h(SliderThumb)),
);

describe("monochrome state cue", () => {
  afterEach(unmountAll);

  it.each(CASES)("%s paints selected apart from unselected", async (_name, label, off, on) => {
    const unselected = await mountList(off, OPTIONS);
    const selected = await mountList(on, OPTIONS);
    expect(JSON.stringify([selected.frame(), selected.cell(label)])).not.toBe(
      JSON.stringify([unselected.frame(), unselected.cell(label)]),
    );
  });

  it("keeps the focused slider thumb visibly apart from the unfocused one", async () => {
    const idle = await mountList(THUMB, OPTIONS);
    const focused = await mountList(THUMB, OPTIONS);
    await focused.user.keyboard("{Tab}{Tab}");
    // Focus swaps the glyph, so the cue survives without colour.
    expect(idle.frame()).not.toContain("◆");
    expect(focused.frame()).toContain("◆");
  });

  it("does not underline the text of a focused input: its caret already shows focus", async () => {
    const field = h(Input, { defaultValue: "Alpha" });
    const idle = await mountList(field, OPTIONS);
    const focused = await mountList(field, OPTIONS);
    await focused.user.keyboard("{Tab}");
    expect(focused.cell("A")).toEqual(idle.cell("A"));
  });
});
