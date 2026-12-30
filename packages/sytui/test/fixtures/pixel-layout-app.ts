// Components with a line between two parts, named by the environment, for
// `pixel-layout-pictures.test.ts`: the lines are green and the text red (the swatch is blue, its dot white).
import { createElement as h, type ReactElement } from "react";
import { Autocomplete } from "../../src/components/autocomplete/index.ts";
import { Button } from "../../src/components/button/index.ts";
import {
  ColorSwatchPicker,
  ColorSwatchPickerItem,
} from "../../src/components/color-swatch-picker/index.ts";
import { Markdown } from "../../src/components/markdown/index.ts";
import { Menu, MenuItem } from "../../src/components/menu/index.ts";
import { Notice, NoticeTitle } from "../../src/components/notice/index.ts";
import { DialogTrigger, Popover } from "../../src/components/popover/index.ts";
import { Separator } from "../../src/components/separator/index.ts";
import {
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
} from "../../src/components/table/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { ThemeProvider } from "../../src/index.ts";

const COMPONENTS: Readonly<Record<string, () => ReactElement>> = {
  table: () =>
    h(
      Table,
      { "aria-label": "t", className: "w-[20ch] border-0" },
      h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
      h(
        TableBody,
        null,
        h(Row, { id: "ada" }, h(Cell, null, "Ada")),
        h(Row, { id: "lin" }, h(Cell, null, "Lin")),
      ),
    ),
  lineless: () =>
    h(
      Table,
      { "aria-label": "t", className: "w-[20ch] border-0" },
      h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
      h(
        TableBody,
        null,
        h(
          Row,
          { id: "ada", className: "border-0 bg-[#0000ff] text-[#ff0000]" },
          h(Cell, null, "Ada"),
        ),
        h(Row, { id: "lin", className: "border-0 text-[#ff0000]" }, h(Cell, null, "Lin")),
      ),
    ),
  markdown: () =>
    h(
      "div",
      { className: "text-[#ff0000]" },
      h(Markdown, { source: "| Name |\n| --- |\n| Ada |" }),
    ),
  "fit-markdown": () =>
    h(
      "div",
      { className: "w-fit text-[#ff0000]" },
      h(Markdown, { source: "| Name | State |\n| --- | --- |\n| Ada | ok |" }),
    ),
  separator: () =>
    h(
      "div",
      { className: "flex flex-col w-[20ch]" },
      h("span", { className: "text-[#ff0000]" }, "ooo"),
      h(Separator, { className: "border-[#00ff00]" }),
      h("span", { className: "text-[#ff0000]" }, "ooo"),
    ),
  notice: () =>
    h("div", { className: "flex flex-col" }, h(Notice, null, h(NoticeTitle, null, "ooo"))),
  popover: () =>
    h(
      DialogTrigger,
      { defaultOpen: true },
      h(Button, null, "x"),
      h(Popover, null, h("span", { className: "text-[#ff0000]" }, "ooo")),
    ),
  autocomplete: () =>
    h(
      Autocomplete,
      null,
      h(TextField, { "aria-label": "a" }, h(Input)),
      h(Menu, { "aria-label": "m" }, h(MenuItem, { id: "a" }, "ooo")),
    ),
  swatch: () =>
    h(
      ColorSwatchPicker,
      { "aria-label": "c", defaultValue: "#0000ff" },
      h(ColorSwatchPickerItem, { color: "#0000ff" }),
    ),
};

export function App(): ReactElement {
  const component = COMPONENTS[process.env.SYTUI_TEST_COMPONENT ?? ""];
  if (component === undefined) throw new Error("no such component");
  return h(
    ThemeProvider,
    {
      theme: {
        "--color-border": "#00ff00",
        "--color-foreground": "#ff0000",
        "--color-muted-foreground": "#ff0000",
        "--color-ring": "#00ff00",
      },
    },
    h(component),
  );
}
