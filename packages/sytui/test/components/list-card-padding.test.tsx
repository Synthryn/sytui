// A list drawn as a card keeps a row above and below its items on the pixel route, so the highlight
// of an end row stays clear of the rounded corners. Cells have no corner and spend no row on it.
import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { GridList, GridListItem } from "../../src/components/grid-list/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { mount, unmountAll } from "./support.ts";

/** Each list, with the rows from its first item to its second on the pixel route. */
const LISTS: readonly (readonly [string, number, () => ReactElement])[] = [
  [
    "Menu",
    1,
    () => h(Menu, { "aria-label": "m" }, h(MenuItem, null, "First"), h(MenuItem, null, "Last")),
  ],
  [
    "ListBox",
    1,
    () =>
      h(
        ListBox,
        { "aria-label": "l" },
        h(ListBoxItem, null, "First"),
        h(ListBoxItem, null, "Last"),
      ),
  ],
  [
    "GridList",
    // A grid list also separates its pixel rows from each other.
    2,
    () =>
      h(
        GridList,
        { "aria-label": "g" },
        h(GridListItem, { textValue: "First" }, "First"),
        h(GridListItem, { textValue: "Last" }, "Last"),
      ),
  ],
];

/** The rows of the list's two items and of the text that follows it. */
async function rowsOf(list: () => ReactElement, pixels: boolean): Promise<number[]> {
  const view = await mount(
    h(
      PixelRouteContext.Provider,
      { value: pixels },
      h("div", { className: "flex flex-col" }, list(), h("div", null, "After")),
    ),
    { columns: 30, rows: 12 },
  );
  const lines = view.frame().split("\n");
  return ["First", "Last", "After"].map((text) => lines.findIndex((line) => line.includes(text)));
}

describe("lists drawn as cards", () => {
  afterEach(unmountAll);

  it.each(LISTS)("%s leaves no row above or below its items on cells", async (_name, _, list) => {
    expect(await rowsOf(list, false)).toEqual([0, 1, 2]);
  });

  it.each(LISTS)(
    "%s leaves one row above and below on the pixel route",
    async (_name, between, list) => {
      expect(await rowsOf(list, true)).toEqual([1, 1 + between, 3 + between]);
    },
  );

  it("adds no row in a popover, whose border already takes one", async () => {
    const popup = h(
      Popover,
      null,
      h(ListBox, null, h(ListBoxItem, null, "First"), h(ListBoxItem, null, "Last")),
    );
    const view = await mount(
      h(
        PixelRouteContext.Provider,
        { value: true },
        h(Select, { "aria-label": "s", isOpen: true }, h(Button, null, h(SelectValue)), popup),
      ),
      { columns: 30, rows: 16 },
    );
    const lines = view.frame().split("\n");
    // The last match: the trigger above the popover has a border too.
    const rowOf = (part: RegExp): number => lines.findLastIndex((line) => part.test(line));
    expect([rowOf(/First/u), rowOf(/Last/u)]).toEqual([rowOf(/╭/u) + 1, rowOf(/╰/u) - 1]);
  });
});
