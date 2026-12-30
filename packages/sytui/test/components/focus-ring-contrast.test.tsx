import { describe, expect, it } from "vitest";
import { createElement as h, type ReactElement } from "react";

import {
  Button,
  Chip,
  Pagination,
  Tab,
  TabList,
  Tabs,
  Tag,
  TagGroup,
  TagList,
  ToggleButton,
} from "../../src/components/index.ts";
import { render, type RenderResult, type TerminalCell } from "../../src/testing.ts";

const COLUMNS = 40;
const ROWS = 12;

type Colour = TerminalCell["foreground"];

interface Painted {
  readonly text: string;
  readonly foreground: Colour;
  readonly background: Colour;
}

function luminance(colour: string): number {
  const channels = colour.match(/\d+/gu) ?? [];
  const [red = 0, green = 0, blue = 0] = channels.map((channel) => {
    const value = Number(channel) / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(one: Colour, other: Colour): number {
  const [low = 0, high = 0] = [luminance(String(one)), luminance(String(other))].toSorted(
    (a, b) => a - b,
  );
  return (high + 0.05) / (low + 0.05);
}

function paint(view: RenderResult): Painted[] {
  return Array.from({ length: ROWS * COLUMNS }, (_, at) => {
    const { text, foreground, background } = view.cellAt(at % COLUMNS, Math.floor(at / COLUMNS));
    return { text, foreground, background };
  });
}

/**
 * The contrast of every mark focus added: a line of a ring against the cell it lies on, a new fill
 * against the page.
 */
function marks(before: readonly Painted[], after: readonly Painted[]): number[] {
  const page = before.at(-1)?.background ?? null;
  return after.flatMap((cell, at) => {
    const old = before[at];
    if (/[\u2500-\u259f]/u.test(cell.text) && cell.text !== old?.text) {
      return [contrast(cell.foreground, cell.background)];
    }
    return cell.background !== old?.background ? [contrast(cell.background, page)] : [];
  });
}

const CONTROLS: Readonly<Record<string, () => ReactElement>> = {
  "a primary button": () => h(Button, null, "Save"),
  "a destructive button": () => h(Button, { variant: "destructive" }, "Delete"),
  "a secondary button": () => h(Button, { variant: "secondary" }, "Cancel"),
  "a small button": () => h(Button, { size: "small" }, "Save"),
  "a selected toggle button": () => h(ToggleButton, { defaultSelected: true }, "Bold"),
  "a selected tab": () =>
    h(Tabs, null, h(TabList, { "aria-label": "t" }, h(Tab, { id: "a" }, "One"))),
  "a selected tag": () =>
    h(
      TagGroup,
      { "aria-label": "t", selectionMode: "single", defaultSelectedKeys: ["a"] },
      h(TagList, null, h(Tag, { id: "a" }, "Ada")),
    ),
  "the current page": () => h(Pagination, { pageCount: 1 }),
  "a small current page": () => h(Pagination, { pageCount: 1, size: "small" }),
  "a chip": () => h(Chip, { onPress: () => undefined }, "draft"),
  // No room around it: the ring moves onto the button's own fill.
  "a button clipped to its box": () =>
    h("div", { className: "flex h-12 w-10 flex-col overflow-hidden" }, h(Button, null, "Save")),
  "a button clipped to its first row": () =>
    h("div", { className: "flex h-3 w-10 flex-col overflow-hidden" }, h(Button, null, "Save")),
  "a button between two lines": () =>
    h(
      "div",
      { className: "flex flex-col" },
      h("p", null, "abcdefgh"),
      h(Button, null, "Save"),
      h("p", null, "abcdefgh"),
    ),
};

describe("keyboard focus on cells", () => {
  describe.each(["light", "dark"] as const)("in the %s scheme", (colorScheme) => {
    it.each(Object.keys(CONTROLS))("shows on %s at 3:1 or more", async (name) => {
      const view = await render(
        h(
          "div",
          { className: "flex h-full flex-col items-start bg-background p-2" },
          CONTROLS[name]?.(),
        ),
        {
          columns: COLUMNS,
          rows: ROWS,
          styleEnvironment: { colorDepth: "truecolor", colorScheme },
        },
      );
      const before = paint(view);
      await view.user.keyboard("{Tab}");
      const found = marks(before, paint(view));
      await view.unmount();
      expect(found.length).toBeGreaterThan(0);
      expect(Math.min(...found)).toBeGreaterThanOrEqual(3);
    });
  });
});
