import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, ToggleButton } from "../../src/components/index.ts";
import calendarDoc from "../../../../showcase/src/docs/calendar/calendar.doc.tsx";
import { Checkbox } from "../../src/components/checkbox/checkbox.ts";
import rangeCalendarDoc from "../../../../showcase/src/docs/range-calendar/range-calendar.doc.tsx";
import disclosureDoc from "../../../../showcase/src/docs/disclosure/disclosure.doc.tsx";
import treeDoc from "../../../../showcase/src/docs/tree/tree.doc.tsx";
import swatchDoc from "../../../../showcase/src/docs/color-swatch-picker/color-swatch-picker.doc.tsx";
import datePickerDoc from "../../../../showcase/src/docs/date-picker/date-picker.doc.tsx";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Switch } from "../../src/components/switch/switch.ts";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/tabs/index.ts";
import toastDoc from "../../../../showcase/src/docs/toast/toast.doc.tsx";
import { boxAround, find, must, offCentre } from "./centering-support.ts";
import { boxes } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

const CALENDAR_SIZE = { columns: 60, rows: 30 };

const column = (control: ReactElement): ReactElement =>
  h("div", { className: "flex-col w-[40ch]" }, control);

const CONTROLS: readonly (readonly [string, string, ReactElement, string])[] = [
  ["Button", "button", h(Button, null, "Save"), "Save"],
  ["ToggleButton", "button", h(ToggleButton, null, "Bold"), "Bold"],
  ["Checkbox", "checkbox", h(Checkbox, { defaultSelected: true }, "Agree"), "✓"],
  ["Checkbox label", "checkbox", h(Checkbox, null, "Agree"), "Agree"],
  [
    "Radio",
    "radio",
    h(RadioGroup, { "aria-label": "p" }, h(Radio, { value: "a" }, "Alpha")),
    "Alpha",
  ],
  [
    "Radio label",
    "radio",
    h(RadioGroup, { "aria-label": "p" }, h(Radio, { value: "a" }, "Alpha")),
    "Alpha",
  ],
  ["Switch label", "switch", h(Switch, null, "Wifi"), "Wifi"],
  [
    "Tab",
    "tab",
    h(
      Tabs,
      null,
      h(TabList, { "aria-label": "t" }, h(Tab, { id: "a" }, "One")),
      h(TabPanel, { id: "a" }, "p"),
    ),
    "One",
  ],
  [
    "MenuItem",
    "menuitem",
    h(Menu, { "aria-label": "m" }, h(MenuItem, { id: "a" }, "Rename")),
    "Rename",
  ],
  [
    "ListBoxItem",
    "option",
    h(ListBox, { "aria-label": "l" }, h(ListBoxItem, { id: "a" }, "Apple")),
    "Apple",
  ],
];

describe("centred content", () => {
  afterEach(unmountAll);

  it.each(CONTROLS)(
    "%s: the glyph or label is on the control's centre row",
    async (_name, role, control, text) => {
      const view = await mount(column(control));
      const box = must(boxes(role)[0], role);
      expect(offCentre(find(view, text).row, box)).toBeLessThanOrEqual(0.5);
    },
  );

  it("a calendar's paging buttons sit on the first and last weekday columns, the title centred between", async () => {
    await mount(h(calendarDoc.Demo), CALENDAR_SIZE);
    const [previous, next] = [
      must(boxes("button")[0], "previous"),
      must(boxes("button")[1], "next"),
    ];
    const heading = must(boxes("heading")[0], "heading");
    const headers = boxes("columnheader");
    const first = must(headers[0], "first weekday");
    const last = must(headers[headers.length - 1], "last weekday");
    expect(previous.column).toBe(first.column);
    expect(next.column + next.width).toBe(last.column + last.width);
    const gridMiddle = (first.column + last.column + last.width) / 2;
    expect(Math.abs(heading.column + heading.width / 2 - gridMiddle)).toBeLessThanOrEqual(1);
  });

  it("a calendar day is a block of five cells by three rows, the same for every day", async () => {
    await mount(h(calendarDoc.Demo), CALENDAR_SIZE);
    const cells = boxes("gridcell");
    expect(new Set(cells.map((cell) => `${String(cell.width)}x${String(cell.height)}`))).toEqual(
      new Set(["5x3"]),
    );
  });

  it("a range's band is a block of rows with its day numbers on the middle one, so they share a centre line", async () => {
    const view = await mount(h(rangeCalendarDoc.Demo), CALENDAR_SIZE);
    const band = must(boxes("gridcell")[8], "June 8");
    const numbers = find(view, "8");
    expect(band.height).toBe(3);
    expect(numbers.row).toBe(band.row + 1);
    expect(find(view, "12").row).toBe(band.row + 1);
  });

  it("a calendar day is centred in its cell", async () => {
    const view = await mount(h(calendarDoc.Demo), CALENDAR_SIZE);
    const cell = must(boxes("gridcell")[10], "June 10");
    const at = find(view, "10");
    expect(Math.abs(at.column - cell.column - (cell.width - 2) / 2)).toBeLessThanOrEqual(0.5);
    expect(offCentre(at.row, cell)).toBe(0);
  });

  it("the tree and disclosure demos draw their chevrons with the icon glyphs, not the small triangles", async () => {
    const tree = await mount(h(treeDoc.Demo));
    expect(tree.frame()).toContain("\uf078");
    expect(tree.frame()).toContain("\uf054");
    await unmountAll();
    const disclosure = await mount(h(disclosureDoc.Demo));
    expect(disclosure.frame()).toMatch(/[\uf054\uf078] Details/u);
    expect(`${tree.frame()}${disclosure.frame()}`).not.toMatch(/[▾▸]/u);
  });

  it("the swatch picker's dot is in the middle cell of its swatch", async () => {
    const view = await mount(h(swatchDoc.Demo));
    const dot = find(view, "●");
    const swatch = boxAround(boxes("img"), dot.column);
    expect(swatch.width % 2).toBe(1);
    expect(dot.column - swatch.column).toBe((swatch.width - 1) / 2);
    expect(offCentre(dot.row, swatch)).toBeLessThanOrEqual(0.5);
  });

  it("a toast's close glyph is centred on the toast's content rows and inside its button", async () => {
    const view = await mount(h(toastDoc.Demo), { columns: 80, rows: 12 });
    const toast = must(boxes("alert")[0], "toast");
    const buttons = boxes("button");
    const close = must(buttons[buttons.length - 1], "close button");
    const glyph = find(view, "\uf00d");
    const content = { ...toast, row: toast.row + 1, height: toast.height - 2 };
    expect(offCentre(glyph.row, content)).toBeLessThanOrEqual(0.5);
    expect(offCentre(glyph.row, close)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(glyph.column - (close.column + (close.width - 1) / 2))).toBeLessThanOrEqual(
      0.5,
    );
  });

  it("a date picker's segments are on the centre row of their box", async () => {
    const view = await mount(h(datePickerDoc.Demo), { columns: 80, rows: 12 });
    const groups = boxes("group");
    const group = must(groups[groups.length - 1], "group");
    expect(offCentre(find(view, "6/10/2026").row, group)).toBeLessThanOrEqual(0.5);
  });
});
