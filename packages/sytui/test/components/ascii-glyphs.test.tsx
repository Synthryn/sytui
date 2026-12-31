import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Chart } from "../../src/components/chart/index.ts";
import { CodeBlock } from "../../src/components/code-block/index.ts";
import {
  ColorSwatchPicker,
  ColorSwatchPickerItem,
} from "../../src/components/color-swatch-picker/index.ts";
import { CommandPalette } from "../../src/components/command-palette/index.ts";
import { Markdown } from "../../src/components/markdown/index.ts";
import { Menu, MenuItem, MenuTrigger, SubmenuTrigger } from "../../src/components/menu/index.ts";
import { DialogTrigger, OverlayArrow, Popover } from "../../src/components/popover/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const ASCII = {
  columns: 80,
  rows: 24,
  painted: true,
  tailwind: { theme: componentThemeCss() },
  styleEnvironment: { ascii: true },
} as const;

/** The signs on the screen that are not ASCII. */
const strange = (view: Mounted): string[] => view.frame().match(/[^\n\u0020-\u007e]/gu) ?? [];

const points = [
  { label: "a", value: 1 },
  { label: "b", value: 3 },
];

const CASES: readonly (readonly [string, ReactElement, string])[] = [
  ["Markdown bullets", h(Markdown, { source: "- one\n  - two\n    - three" }), "* one"],
  [
    "a capped code block",
    h(CodeBlock, { code: "one\ntwo\nthree", maxLines: 1 }),
    "... 2 more lines",
  ],
  [
    "a submenu mark",
    h(
      MenuTrigger,
      { defaultOpen: true },
      h(Button, null, "File"),
      h(
        Popover,
        null,
        h(
          Menu,
          { "aria-label": "File" },
          h(
            SubmenuTrigger,
            null,
            h(MenuItem, { id: "share" }, "Share"),
            h(Popover, null, h(Menu, { "aria-label": "Share" }, h(MenuItem, { id: "m" }, "Mail"))),
          ),
        ),
      ),
    ),
    ">",
  ],
  [
    "the hints of the command palette",
    h(CommandPalette, {
      defaultOpen: true,
      sources: [{ id: "c", title: "Commands", items: [{ id: "a", label: "Open" }] }],
      onAction: () => undefined,
    }),
    "Up/Down",
  ],
  [
    "a popover arrow",
    h(
      DialogTrigger,
      { defaultOpen: true },
      h(Button, null, "Open"),
      h(Popover, { placement: "bottom" }, h(OverlayArrow), h("text", null, "body")),
    ),
    "^",
  ],
  [
    "a chart legend",
    h(Chart, {
      label: "c",
      width: 30,
      height: 6,
      showLegend: true,
      series: [
        { id: "one", label: "One", kind: "line", points },
        { id: "two", label: "Two", kind: "line", points },
      ],
    }),
    "+ Two",
  ],
  [
    "the chosen swatch",
    h(
      ColorSwatchPicker,
      { "aria-label": "Colour", defaultValue: "#ff0000" },
      h(ColorSwatchPickerItem, { color: "#ff0000" }),
    ),
    "*",
  ],
];

describe("the ASCII profile", () => {
  afterEach(unmountAll);

  it.each(CASES)("draws %s in ASCII", async (_name, element, shown) => {
    const view = await mount(element, ASCII);
    expect(view.frame()).toContain(shown);
    expect(strange(view)).toEqual([]);
  });
});
