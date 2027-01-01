// Components with a line between two parts, named by the environment, for
// `pixel-layout-pictures.test.ts`: the lines are green and the text red (the swatch is blue, its dot white).
import { createElement as h, type ReactElement } from "react";
import { CalendarDate } from "@internationalized/date";
import { Autocomplete } from "../../src/components/autocomplete/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { CodeBlock } from "../../src/components/code-block/index.ts";
import { DiffView } from "../../src/components/diff-view/index.ts";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../../src/components/resizable-panes/index.ts";
import {
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
} from "../../src/components/calendar/index.ts";
import {
  ColorSwatchPicker,
  ColorSwatchPickerItem,
} from "../../src/components/color-swatch-picker/index.ts";
import { DateField, DateInput, DateSegment } from "../../src/components/date-field/index.ts";
import { DatePicker } from "../../src/components/date-picker/index.ts";
import {
  EmptyState,
  EmptyStateDescription,
  EmptyStateTitle,
} from "../../src/components/empty-state/index.ts";
import { Group } from "../../src/components/group/group.ts";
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
import { TokenField, TokenInput } from "../../src/components/token-field/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { ThemeProvider } from "../../src/index.ts";

/** A small `TokenField`: its edge is green, what it holds red. */
const tokens = (className: string): ReactElement =>
  h(
    ThemeProvider,
    { theme: { "--color-input": "#00ff00", "--color-secondary-foreground": "#ff0000" } },
    h(
      TokenField,
      { "aria-label": "t", defaultValue: ["ooo", "uuu"] },
      h(TokenInput, { size: "small", placeholder: "ooo", className }),
    ),
  );

const BUSY = "data-[pending]:bg-[#0000ff] data-[pending]:text-[#ff0000]";

const COMPONENTS: Readonly<Record<string, () => ReactElement>> = {
  // August 31 2026 is the Monday of the last week: Left goes to its Sunday, in the grid's corner.
  picker: () =>
    h(
      ThemeProvider,
      { theme: { "--color-ring": "#0000ff", "--color-primary": "#ff00ff" } },
      h(
        DatePicker,
        { "aria-label": "d", autoFocus: true, defaultValue: new CalendarDate(2026, 8, 31) },
        h(
          Group,
          null,
          h(DateInput, { children: (segment) => h(DateSegment, { segment }) }),
          h(Button, null, "v"),
        ),
        h(
          Popover,
          null,
          h(
            Calendar,
            null,
            h(
              CalendarGrid,
              null,
              h(CalendarGridBody, { children: (date) => h(CalendarCell, { date }) }),
            ),
          ),
        ),
      ),
    ),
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
  "small-table": () =>
    h(
      ThemeProvider,
      { theme: { "--color-accent": "#0000ff", "--color-primary": "#ffffff" } },
      h(
        Table,
        {
          "aria-label": "t",
          className: "w-[20ch]",
          size: "small",
          selectionMode: "multiple",
          defaultSelectedKeys: "all",
        },
        h(TableHeader, null, h(Column, { id: "name", isRowHeader: true }, "Name")),
        h(
          TableBody,
          null,
          h(Row, { id: "ada" }, h(Cell, null, "Ada")),
          h(Row, { id: "lin" }, h(Cell, null, "Lin")),
        ),
      ),
    ),
  "tokens-row": () => tokens("w-[30ch]"),
  "tokens-wrapped": () => tokens("w-[16ch]"),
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
  // The block starts `SYTUI_TEST_DROP` pixels down, between two cells.
  code: () =>
    h(
      ThemeProvider,
      { theme: { "--color-card": "#0000ff" } },
      h(
        "div",
        { className: "flex flex-col w-[20ch]" },
        h("div", { style: { height: `${process.env.SYTUI_TEST_DROP ?? "0"}px` } }),
        h(CodeBlock, { code: "a\nb", language: "ts", showLanguage: true }),
      ),
    ),
  diff: () =>
    h(
      ThemeProvider,
      { theme: { "--color-card": "#0000ff" } },
      h(
        "div",
        { className: "flex flex-col w-[20ch]" },
        h("div", { style: { height: `${process.env.SYTUI_TEST_DROP ?? "0"}px` } }),
        h(DiffView, { patch: "@@ -1 +1,2 @@\n a\n+b\n" }),
      ),
    ),
  grip: () =>
    h(
      ThemeProvider,
      { theme: { "--color-muted-foreground": "#00ff00" } },
      h(
        "div",
        { className: "flex w-[20ch] h-[5lh]" },
        h(
          ResizablePanelGroup,
          { orientation: "vertical" },
          h(ResizablePanel, { defaultSize: 50 }),
          h(ResizableHandle, { withHandle: true }),
          h(ResizablePanel, { defaultSize: 50 }),
        ),
      ),
    ),
  notice: () =>
    h("div", { className: "flex flex-col" }, h(Notice, null, h(NoticeTitle, null, "ooo"))),
  empty: () =>
    h(
      EmptyState,
      { className: "py-0" },
      h(EmptyStateTitle, { className: "text-[#ff0000]" }, "No projects yet"),
      h(
        EmptyStateDescription,
        { className: "text-[#00ff00]" },
        "Nothing here yet",
      ),
    ),
  // A filled box over text, drawn away from where layout put it.
  translated: () =>
    h(
      "div",
      { className: "relative flex flex-col" },
      h(CodeBlock, { code: "left half of the line right half of it" }),
      h("div", {
        className: "absolute top-4 left-0 w-[15ch] h-4 translate-x-full bg-[#0000ff]",
      }),
    ),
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
  pending: () =>
    h("div", { className: "ps-4" }, h(Button, { isPending: true, className: BUSY }, "Save")),
  idle: () =>
    h(
      "div",
      { className: "ps-4" },
      h(Button, { className: "bg-[#0000ff] text-[#ff0000]" }, "Save"),
    ),
  date: () =>
    h(
      DateField,
      { "aria-label": "d", autoFocus: true, defaultValue: new CalendarDate(2026, 12, 10) },
      h(DateInput, { className: "border-0 bg-[#0000ff]" }),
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
        "--color-ring-foreground": "#ffffff",
      },
    },
    h(component),
  );
}
