import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Badge } from "../../src/components/badge/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { Chip } from "../../src/components/chip/index.ts";
import { Keyboard } from "../../src/components/keyboard/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Markdown } from "../../src/components/markdown/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { SidebarItem } from "../../src/components/sidebar/index.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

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

  it.each([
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
      "sidebar",
      column(h(SidebarItem, null, "Open"), h(SidebarItem, { "aria-current": "page" }, "Rename")),
    ],
  ])("inverts the selected row of a %s, and no other", async (_name, rows) => {
    const view = await mount(rows, SIXTEEN);
    expect(view.cell("Rename").inverse).toBe(true);
    expect(view.cell("Open").inverse).toBe(false);
  });

  it("keeps hover, selection and focus of a row apart", async () => {
    const view = await mount(
      h(
        ListBox,
        { "aria-label": "Files", selectionMode: "single", defaultSelectedKeys: ["b"] },
        h(ListBoxItem, { id: "a" }, "Open"),
        h(ListBoxItem, { id: "b" }, "Rename"),
        h(ListBoxItem, { id: "c" }, "Delete"),
      ),
      SIXTEEN,
    );
    await view.user.hover(view.getByText("Delete"));
    expect(view.cell("Delete")).toMatchObject({ underline: true, inverse: false });
    expect(view.cell("Open")).toMatchObject({ underline: false, inverse: false });
    expect(view.cell("Rename")).toMatchObject({ underline: false, inverse: true });
    // The focus fill shows on the selected row too: inverting it would take the fill away.
    await view.user.keyboard("{Tab}");
    expect(view.cell("Rename")).toMatchObject({ underline: true, inverse: false });
  });

  it("gives inline code a fill that stands on the page", async () => {
    const page = h(
      "div",
      { className: "bg-background" },
      h(Markdown, { source: "Run `test` now" }),
    );
    const view = await mount(page, SIXTEEN);
    expect(view.cell("test").background).not.toEqual(view.cell("now").background);
  });
});
