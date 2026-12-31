import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { SytuiFrameAccessibility } from "../../src/facade-types.ts";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { CodeBlock } from "../../src/components/code-block/index.ts";
import { DiffView } from "../../src/components/diff-view/index.ts";
import { Markdown } from "../../src/components/markdown/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { Link } from "../../src/components/link/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { Modal } from "../../src/components/modal/index.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { Switch } from "../../src/components/switch/index.ts";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/tabs/index.ts";
import { TextArea } from "../../src/components/text-area/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { Tooltip, TooltipTrigger } from "../../src/components/tooltip/index.ts";
import { Breadcrumb, Breadcrumbs } from "../../src/components/breadcrumbs/index.ts";
import { CheckboxGroup } from "../../src/components/checkbox-group/index.ts";
import { Disclosure, DisclosurePanel } from "../../src/components/disclosure/index.ts";
import { Group } from "../../src/components/group/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { Heading } from "../../src/components/heading/index.ts";
import { Label } from "../../src/components/label/index.ts";
import { Meter } from "../../src/components/meter/index.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { ProgressBar } from "../../src/components/progress-bar/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Separator } from "../../src/components/separator/index.ts";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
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
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { Toolbar } from "../../src/components/toolbar/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { columns: 60, rows: 20 };
// Untyped objects: `createElement` has no `data-*` props, unlike JSX.
const DIALOG_ID: object = { "data-testid": "t-dialog" };
const T: object = { "data-testid": "t" };

const CASES: readonly (readonly [string, () => ReactElement])[] = [
  ["Button", () => h(Button, T, "Go")],
  ["Link", () => h(Link, T, "Docs")],
  ["Checkbox", () => h(Checkbox, T, "Agree")],
  ["Switch", () => h(Switch, T, "Wifi")],
  ["TextField", () => h(TextField, T, h(Input))],
  ["Input", () => h(TextField, null, h(Input, T))],
  ["TextArea", () => h(TextField, null, h(TextArea, T))],
  ["SearchField", () => h(SearchField, { ...T, "aria-label": "s" }, h(Input))],
  [
    "Tabs",
    () =>
      h(
        Tabs,
        T,
        h(TabList, { "aria-label": "t" }, h(Tab, { id: "a" }, "Alpha")),
        h(TabPanel, { id: "a" }, "pa"),
      ),
  ],
  [
    "Tab",
    () =>
      h(
        Tabs,
        null,
        h(TabList, { "aria-label": "t" }, h(Tab, { id: "a", ...T }, "Alpha")),
        h(TabPanel, { id: "a" }, "pa"),
      ),
  ],
  ["ListBox", () => h(ListBox, { ...T, "aria-label": "l" }, h(ListBoxItem, { id: "a" }, "Alpha"))],
  [
    "ListBoxItem",
    () => h(ListBox, { "aria-label": "l" }, h(ListBoxItem, { id: "a", ...T }, "Alpha")),
  ],
  ["Menu", () => h(Menu, { ...T, "aria-label": "m" }, h(MenuItem, { id: "a" }, "Rename"))],
  ["MenuItem", () => h(Menu, { "aria-label": "m" }, h(MenuItem, { id: "a", ...T }, "Rename"))],
  [
    "Modal+Dialog",
    () =>
      h(
        Modal,
        { isOpen: true, ...T },
        h(Dialog, { "aria-label": "d", ...DIALOG_ID }, h(Button, null, "ok")),
      ),
  ],
  [
    "Tooltip",
    () => h(TooltipTrigger, { isOpen: true }, h(Button, null, "alpha"), h(Tooltip, T, "tip")),
  ],
  ["ToggleButton", () => h(ToggleButton, T, "Bold")],
  ["Toolbar", () => h(Toolbar, { ...T, "aria-label": "x" }, h(Button, null, "a"))],
  ["Group", () => h(Group, { ...T, "aria-label": "g" }, h("text", null, "m"))],
  ["Heading", () => h(Heading, T, "Title")],
  ["Label", () => h(Label, T, "Name")],
  ["Separator", () => h("view", { className: "flex-col" }, h("text", null, "a"), h(Separator, T))],
  ["Meter", () => h(Meter, { ...T, "aria-label": "m", value: 50, locale: "en-US" })],
  ["ProgressBar", () => h(ProgressBar, { ...T, "aria-label": "p", value: 50, locale: "en-US" })],
  ["NumberField", () => h(NumberField, { ...T, "aria-label": "n" }, h(Group, null, h(Input)))],
  ["RadioGroup", () => h(RadioGroup, { ...T, "aria-label": "r" }, h(Radio, { value: "a" }, "A"))],
  ["Radio", () => h(RadioGroup, { "aria-label": "r" }, h(Radio, { value: "a", ...T }, "A"))],
  [
    "CheckboxGroup",
    () => h(CheckboxGroup, { ...T, "aria-label": "c" }, h(Checkbox, { value: "a" }, "A")),
  ],
  [
    "Slider",
    () =>
      h(
        Slider,
        { ...T, "aria-label": "s" },
        h(SliderTrack, null, h(SliderThumb, { "aria-label": "v" })),
      ),
  ],
  [
    "SliderThumb",
    () =>
      h(
        Slider,
        { "aria-label": "s" },
        h(SliderTrack, null, h(SliderThumb, { "aria-label": "v", ...T })),
      ),
  ],
  [
    "Disclosure",
    () =>
      h(Disclosure, T, h(Button, { slot: "trigger" }, "More"), h(DisclosurePanel, null, "body")),
  ],
  [
    "GridList",
    () => h(GridList, { ...T, "aria-label": "g" }, h(GridListItem, { id: "a" }, "Alpha")),
  ],
  [
    "GridListItem",
    () => h(GridList, { "aria-label": "g" }, h(GridListItem, { id: "a", ...T }, "Alpha")),
  ],
  [
    "TagGroup",
    () => h(TagGroup, { ...T, "aria-label": "t" }, h(TagList, null, h(Tag, { id: "a" }, "Ada"))),
  ],
  [
    "Tag",
    () => h(TagGroup, { "aria-label": "t" }, h(TagList, null, h(Tag, { id: "a", ...T }, "Ada"))),
  ],
  [
    "Breadcrumbs",
    () => h(Breadcrumbs, { ...T, "aria-label": "b" }, h(Breadcrumb, { id: "a" }, "Home")),
  ],
  [
    "Tree",
    () =>
      h(
        Tree,
        { ...T, "aria-label": "f" },
        h(TreeItem, { id: "a", textValue: "a" }, h(TreeItemContent, { children: "Src" })),
      ),
  ],
  [
    "Select",
    () =>
      h(
        Select,
        T,
        h(Label, null, "Fruit"),
        h(Button, null, h(SelectValue)),
        h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "a" }, "Apple"))),
      ),
  ],
  ["Markdown", () => h(Markdown, { ...T, source: "Hello" })],
  ["CodeBlock", () => h(CodeBlock, { ...T, code: "let a = 1;", language: "ts" })],
  ["DiffView", () => h(DiffView, { ...T, oldText: "a\n", newText: "b\n" })],
  [
    "Table",
    () =>
      h(
        Table,
        { ...T, "aria-label": "People" },
        h(TableHeader, null, h(Column, { id: "n", isRowHeader: true }, "Name")),
        h(TableBody, null, h(Row, { id: "a" }, h(Cell, null, "Ann"))),
      ),
  ],
];

describe("data-testid forwarding", () => {
  afterEach(unmountAll);
  it.each(CASES)("%s reaches the frame observer with bounds", async (name, element) => {
    const frames: SytuiFrameAccessibility[] = [];
    await mount(element(), { ...SIZE, onFrameAccessibility: (frame) => frames.push(frame) });
    const found = frames.at(-1)?.nodes.find((node) => node.testId === "t");
    expect(found?.bounds?.width, name).toBeGreaterThan(0);
  });
});
