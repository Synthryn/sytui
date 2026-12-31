import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Badge } from "../../src/components/badge/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { Chip } from "../../src/components/chip/index.ts";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { Keyboard } from "../../src/components/keyboard/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Markdown } from "../../src/components/markdown/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { componentThemeCss, DEFAULT_COMPONENT_THEME } from "../../src/components/shared/tokens.ts";
import { SidebarItem } from "../../src/components/sidebar/index.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { Text } from "../../src/components/text/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { Tree, TreeItem, TreeItemContent } from "../../src/components/tree/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import type { TerminalCell } from "../../src/testing.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const TRUE = {
  columns: 60,
  rows: 12,
  painted: true,
  tailwind: { theme: componentThemeCss() },
} as const;
const SIXTEEN = { ...TRUE, styleEnvironment: { colorDepth: "ansi16" } } as const;

const handles = new Map<string, DirectHandle>();
const keep = (id: string) => (handle: DirectHandle | null) => {
  if (handle !== null) handles.set(id, handle);
};

const column = (...children: ReactElement[]): ReactElement =>
  h("div", { className: "flex flex-col items-start" }, ...children);

/** Each control that is nothing but a quiet fill, and how it reads where the fill is lost. */
const FILLED: readonly (readonly [string, ReactElement, string])[] = [
  ["secondary button", h(Button, { size: "small", variant: "secondary" }, "Reset"), "[Reset]"],
  ["disabled button", h(Button, { size: "small", isDisabled: true }, "Save"), "[Save]"],
  ["toggle that is off", h(ToggleButton, { size: "small" }, "Bold"), "[Bold]"],
  ["secondary badge", h(Badge, { variant: "secondary" }, "draft"), "[draft]"],
  ["chip", h(Chip, null, "filter"), "[filter]"],
  ["keycap", h(Keyboard, null, "Esc"), "[Esc]"],
  [
    "tag",
    h(TagGroup, { "aria-label": "Tags" }, h(TagList, null, h(Tag, { id: "a" }, "news"))),
    "[news]",
  ],
];

/** The cell at the end of the row that says `label`, right of its text. */
const rowEnd = (view: Mounted, label: string): TerminalCell => {
  const row = view
    .frame()
    .split("\n")
    .findIndex((line) => line.includes(label));
  return view.cellAt(row, 17);
};
const onPage = (rows: ReactElement): ReactElement =>
  h("div", { className: "bg-background w-[20ch] flex flex-col" }, rows);
/** A list box row with a description and another muted word. */
const described = (id: string, name: string, isDisabled = false): ReactElement =>
  h(
    ListBoxItem,
    { id, textValue: name, isDisabled },
    name,
    h(Text, { slot: "description" }, `${name}-note`),
    h("span", { className: "text-muted-foreground" }, `${name}-by`),
  );

/** A table row of a name and a size. */
const sized = (id: string, name: string, size: string): ReactElement =>
  h(Row, { id }, h(Cell, null, name), h(Cell, null, size));

describe("quiet fills in sixteen colors", () => {
  afterEach(unmountAll);

  it.each(FILLED)("keeps the shape and the width of a %s", async (_name, control, shown) => {
    const row = h(
      "div",
      { className: "flex flex-row items-start", ref: keep("row") },
      control,
      "|",
    );
    const colored = await mount(row, TRUE);
    expect(colored.frame()).not.toContain("[");
    const end = colored.frame().indexOf("|");
    await colored.unmount();
    const view = await mount(row, SIXTEEN);
    expect(view.frame().replaceAll(/\[ +| +\]/gu, (mark) => mark.trim())).toContain(shown);
    expect(view.frame().indexOf("|")).toBe(end);
  });

  it("adds no brackets to a filled button or a toggle that is on", async () => {
    const view = await mount(
      column(
        h(Button, { size: "small" }, "Save"),
        h(Button, { size: "small", variant: "destructive" }, "Delete"),
        h(ToggleButton, { size: "small", defaultSelected: true }, "Bold"),
      ),
      SIXTEEN,
    );
    expect(view.frame()).not.toContain("[");
  });

  const ROWS: readonly (readonly [string, ReactElement])[] = [
    [
      "menu",
      h(
        Menu,
        { "aria-label": "File", selectionMode: "single", defaultSelectedKeys: ["b"] },
        h(MenuItem, { id: "a" }, "Open"),
        h(MenuItem, { id: "b" }, "Rename"),
      ),
    ],
    [
      "list box",
      h(
        ListBox,
        { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["b"] },
        h(ListBoxItem, { id: "a" }, "Open"),
        h(ListBoxItem, { id: "b" }, "Rename"),
      ),
    ],
    [
      "grid list",
      h(
        GridList,
        { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["b"] },
        h(GridListItem, { id: "a", textValue: "Open" }, "Open"),
        h(GridListItem, { id: "b", textValue: "Rename" }, "Rename"),
      ),
    ],
    [
      "tree",
      h(
        Tree,
        { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["b"] },
        h(TreeItem, { id: "a", textValue: "Open" }, h(TreeItemContent, null, "Open")),
        h(TreeItem, { id: "b", textValue: "Rename" }, h(TreeItemContent, null, "Rename")),
      ),
    ],
    [
      "sidebar",
      column(
        h(SidebarItem, { className: "w-[20ch]" }, "Open"),
        h(SidebarItem, { "aria-current": "page", className: "w-[20ch]" }, "Rename"),
      ),
    ],
  ];

  /** Fills that sixteen colors round to the page behind them, as in a light theme. */
  const FALLEN = {
    ...SIXTEEN,
    tailwind: {
      theme: componentThemeCss({
        ...DEFAULT_COMPONENT_THEME,
        "--color-accent": "#1c1c22",
        "--color-sidebar-accent": "#2a2a2e",
      }),
    },
  } as const;

  it.each(ROWS)("fills the whole selected row of a %s where its fill is lost", async (_n, rows) => {
    const view = await mount(onPage(rows), FALLEN);
    expect(rowEnd(view, "Rename").background).not.toEqual(rowEnd(view, "Open").background);
    expect(view.cell("Rename").inverse).toBe(false);
  });

  it.each(ROWS)("keeps the theme's fill of a %s where it stands out", async (_n, rows) => {
    const view = await mount(onPage(rows), SIXTEEN);
    const selected = rowEnd(view, "Rename").background;
    expect(selected).not.toEqual(rowEnd(view, "Open").background);
    await view.unmount();
    const full = await mount(onPage(rows), {
      ...SIXTEEN,
      styleEnvironment: { colorDepth: "ansi256" },
    });
    expect(rowEnd(full, "Rename").background).not.toEqual(rowEnd(full, "Open").background);
  });

  it("marks the whole selected row of a table where its fill is lost", async () => {
    const view = await mount(
      onPage(
        h(
          Table,
          { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["b"] },
          h(TableHeader, null, h(Column, { isRowHeader: true }, "Name"), h(Column, null, "Size")),
          h(TableBody, null, sized("a", "Open", "1kB"), sized("b", "Rename", "2kB")),
        ),
      ),
      FALLEN,
    );
    expect(view.cell("2kB").background).not.toEqual(view.cell("1kB").background);
    expect(view.cell("2kB").foreground).toBe(0);
  });

  it("keeps hover, selection and focus of a row apart", async () => {
    const view = await mount(
      onPage(
        h(
          ListBox,
          { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["b"] },
          h(ListBoxItem, { id: "a" }, "Open"),
          h(ListBoxItem, { id: "b" }, "Rename"),
          h(ListBoxItem, { id: "c" }, "Delete"),
        ),
      ),
      FALLEN,
    );
    const rest = rowEnd(view, "Open").background;
    const selected = rowEnd(view, "Rename").background;
    expect(selected).not.toEqual(rest);
    await view.user.hover(view.getByText("Delete"));
    expect(view.cell("Delete").underline).toBe(true);
    expect(view.cell("Open").underline).toBe(false);
    // The selected row under focus takes the focus fill, and stays apart by its line and weight.
    await view.user.keyboard("{Tab}");
    const focused = rowEnd(view, "Rename").background;
    expect(focused).not.toEqual(selected);
    expect(focused).not.toEqual(rest);
    expect(view.cell("Rename")).toMatchObject({ underline: true, bold: true });
  });

  it("draws the words of a selected row in a colour that reads on its fill", async () => {
    const view = await mount(
      h(
        "div",
        { className: "bg-background w-[30ch] flex flex-col" },
        h(
          ListBox,
          {
            "aria-label": "Files",
            selectionMode: "multiple",
            defaultSelectedKeys: ["a", "b"],
          },
          described("a", "Open"),
          described("b", "Gone", true),
        ),
      ),
      FALLEN,
    );
    const colors = (label: string): unknown => view.cell(label).foreground;
    const words = (name: string): unknown[] => [name, `${name}-note`, `${name}-by`].map(colors);
    expect(words("Open")).toEqual([0, 0, 0]);
    expect(words("Gone")).toEqual([15, 15, 15]);
    await view.user.keyboard("{Tab}");
    expect(words("Open")).toEqual(Array.from({ length: 3 }, () => colors("Open")));
  });

  it("draws a focused row that is not selected in white on the ring's blue", async () => {
    const view = await mount(
      h(
        "div",
        { className: "bg-background w-[30ch] flex flex-col" },
        h(ListBox, { "aria-label": "Files" }, described("a", "Open"), described("b", "Save")),
      ),
      SIXTEEN,
    );
    await view.user.keyboard("{Tab}{Tab}{ArrowDown}");
    // The default theme's ring is drawn as bright blue, on which its dark `ring-foreground` does
    // not read: black there is 4.43 to 1, white 4.74.
    for (const label of ["Save", "Save-note", "Save-by"]) {
      expect(view.cell(label), label).toMatchObject({ foreground: 15, background: 12 });
    }
    expect(view.cell("Open").background).not.toBe(12);
  });

  it("gives inline code a fill that stands on the page", async () => {
    const page = h(
      "div",
      { className: "bg-background" },
      h(Markdown, { source: "Run `test` now" }),
    );
    const view = await mount(page, SIXTEEN);
    expect(view.cell("test").background).not.toEqual(view.cell("now").background);
    expect(view.cell("test").foreground).toBe(0);
  });
});
