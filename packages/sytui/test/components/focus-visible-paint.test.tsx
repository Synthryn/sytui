import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { Link } from "../../src/components/link/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
import { Switch } from "../../src/components/switch/index.ts";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/tabs/index.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const COLUMNS = 40;
const ROWS = 12;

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
    await view.user.keyboard("{Tab}");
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
    await view.user.keyboard("{Tab}");
    const first = paint(view);
    await view.user.keyboard("{ArrowDown}");
    const second = paint(view);
    await view.user.keyboard("{ArrowDown}");
    const third = paint(view);
    expect(new Set([first, second, third]).size).toBe(3);
  });
});
