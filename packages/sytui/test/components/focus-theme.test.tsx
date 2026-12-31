import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import * as library from "../../src/components/index.ts";
import { ThemeProvider } from "../../src/theme-provider/index.ts";
import { CalendarDate } from "@internationalized/date";
import { mount, unmountAll } from "./support.ts";

const {
  Button,
  ListBox,
  ListBoxItem,
  Tabs,
  TabList,
  Tab,
  ToggleButton,
  Calendar,
  CalendarGrid,
  CalendarGridBody,
  CalendarCell,
} = library;

const FILL = "#00ff00";
const PAINTED = { background: "rgb(0,255,0)", foreground: "rgb(0,0,128)" };
const INK = "#000080";

/** Each control with the word that its focused part shows, reached by Tab from the first. */
const CONTROLS: Readonly<Record<string, readonly [string, ReactElement]>> = {
  Button: ["Save", h(Button, { size: "small", variant: "secondary" }, "Save")],
  "list row": ["Row", h(ListBox, { "aria-label": "l" }, h(ListBoxItem, { id: "a" }, "Row"))],
  Tab: [
    "Home",
    h(Tabs, null, h(TabList, { "aria-label": "t", size: "small" }, h(Tab, { id: "a" }, "Home"))),
  ],
  Toggle: ["Bold", h(ToggleButton, { size: "small" }, "Bold")],
  "calendar day": [
    "17",
    h(
      Calendar,
      { "aria-label": "c", defaultFocusedValue: new CalendarDate(2026, 3, 17), autoFocus: true },
      h(
        CalendarGrid,
        null,
        h(CalendarGridBody, { children: (date: CalendarDate) => h(CalendarCell, { date }) }),
      ),
    ),
  ],
};

describe("the focus colors of a theme", () => {
  afterEach(unmountAll);

  it.each(Object.entries(CONTROLS))("fill a focused %s", async (_name, [word, control]) => {
    const view = await mount(
      h(
        ThemeProvider,
        { theme: { "--color-focus": FILL, "--color-focus-foreground": INK } },
        h("div", { className: "flex flex-col items-start" }, control),
      ),
      { painted: true, columns: 40, rows: 14, styleEnvironment: { colorDepth: "truecolor" } },
    );
    await view.user.keyboard("{Tab}");
    const { background, foreground } = view.cell(word);
    expect({ background, foreground }).toEqual(PAINTED);
  });
});
