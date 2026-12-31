import { createElement as h, type ReactElement } from "react";
import { CalendarDate } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { ColorField } from "../../src/components/color-field/index.ts";
import { ComboBox } from "../../src/components/combo-box/index.ts";
import { DateField, DateInput } from "../../src/components/date-field/index.ts";
import { DatePicker } from "../../src/components/date-picker/index.ts";
import { TimeField } from "../../src/components/time-field/index.ts";
import { TextArea } from "../../src/components/text-area/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { ListBox } from "../../src/components/list-box/list-box.ts";
import { ListBoxItem } from "../../src/components/list-box/list-box-item.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { Popover } from "../../src/components/popover/popover.ts";
import { SearchField } from "../../src/components/search-field/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { inputProps } from "./text-field-support.ts";
import { mount, unmountAll } from "./support.ts";

const THEME = {
  painted: true,
  tailwind: {
    theme:
      "@theme { --color-border: #111111; --color-ring: #00ff00; --color-destructive: #ff0000; }",
  },
} as const;

const column = (...children: ReactElement[]): ReactElement =>
  h("view", { className: "flex flex-col w-[30ch]" }, ...children);

/** Holds the focus, so that the fields before it are first measured without a ring. */
const elsewhere = h(Button, { autoFocus: true }, "elsewhere");

const stepper = (props: { size?: "small" | "large"; isInvalid?: boolean } = {}): ReactElement =>
  h(
    NumberField,
    {
      "aria-label": "Amount",
      defaultValue: 7,
      isInvalid: props.isInvalid ?? false,
    },
    h(
      Group,
      props.size === undefined ? null : { size: props.size },
      h(Button, { slot: "decrement" }),
      h(Input),
      h(Button, { slot: "increment" }),
    ),
  );

const select = (props: { size?: "small" | "large"; className?: () => string } = {}): ReactElement =>
  h(
    Select,
    {
      "aria-label": "Fruit",
      ...(props.size === undefined ? {} : { size: props.size }),
    },
    h(
      Button,
      props.className === undefined ? null : { className: props.className },
      h(SelectValue),
      h("text", null, "v"),
    ),
    h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple"))),
  );

const day = new CalendarDate(2026, 6, 10);
const options = h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple")));

const MD_CONTROLS: readonly (readonly [string, () => ReactElement])[] = [
  ["Input", () => h(Input, { "aria-label": "Name", defaultValue: "x" })],
  ["Button", () => h(Button, null, "Go")],
  ["ToggleButton", () => h(ToggleButton, null, "Go")],
  ["Select", () => select()],
  [
    "SearchField",
    () => h(SearchField, { "aria-label": "Find" }, h(Group, null, h(Input), h(Button, null, "x"))),
  ],
  ["NumberField", () => stepper()],
  [
    "ComboBox",
    () =>
      h(
        ComboBox,
        { "aria-label": "Fruit" },
        h(Group, null, h(Input), h(Button, null, "v")),
        options,
      ),
  ],
  ["DateField", () => h(DateField, { "aria-label": "Day", defaultValue: day }, h(DateInput))],
  ["TimeField", () => h(TimeField, { "aria-label": "Time" }, h(DateInput))],
  [
    "ColorField",
    () => h(ColorField, { "aria-label": "Accent", defaultValue: "#e5484d" }, h(Input)),
  ],
  [
    "DatePicker",
    () =>
      h(
        DatePicker,
        { "aria-label": "Day", defaultValue: day },
        h(Group, null, h(DateInput), h(Button, null, "v")),
      ),
  ],
];

describe("field size", () => {
  afterEach(unmountAll);

  it.each(MD_CONTROLS)("a default %s is three rows tall", async (_name, control) => {
    const view = await mount(column(control(), h("text", null, "after")));
    expect(view.getByText("after").row).toBe(3);
  });

  it("an Input is three rows tall with its text on the middle row, and one row at the small size", async () => {
    const view = await mount(
      column(
        h(Input, { "aria-label": "Large", defaultValue: "large" }),
        h("text", null, "between"),
        h(Input, { "aria-label": "Small", size: "small", defaultValue: "small" }),
        h("text", null, "after"),
      ),
    );
    expect(view.getByText("large").row).toBe(1);
    expect(view.getByText("between").row).toBe(3);
    expect(view.getByText("small").row).toBe(4);
    expect(view.getByText("after").row).toBe(5);
  });

  it.each([{}, { size: "small" }] as const)(
    "a TextArea starts its text on the row of an Input beside it with %j",
    async (props) => {
      const view = await mount(
        h(
          "view",
          { className: "flex flex-row items-start w-[50ch]" },
          h(Input, { "aria-label": "Name", defaultValue: "input", ...props }),
          h(TextArea, { "aria-label": "Notes", defaultValue: "area", ...props }),
        ),
      );
      expect(view.getByText("input").row).not.toBeNull();
      expect(view.getByText("area").row).toBe(view.getByText("input").row);
    },
  );

  it("a click on the padding row of a tall Input focuses it, so typing edits it", async () => {
    const view = await mount(
      column(h("text", null, "above"), h(Input, { "aria-label": "Name", defaultValue: "large" })),
    );
    // The box is rows 1 to 3 with its text on row 2.
    await view.user.pointer({ row: 1, column: 12, action: "click" });
    expect(getFocused()?.kind).toBe("input");
    await view.user.type("X");
    expect(inputProps().value).toBe("largeX");
  });

  it("the border, the focus ring and the invalid ring cover all three rows of a tall Input", async () => {
    const view = await mount(
      column(
        h(Input, { "aria-label": "Name", defaultValue: "abc" }),
        h(Input, {
          "aria-label": "Code",
          isInvalid: true,
          defaultValue: "def",
        }),
        elsewhere,
      ),
      THEME,
    );
    const edge = (row: number): unknown => view.cellAt(row, 0).foreground;
    const border = edge(1);
    const invalid = edge(4);
    expect(border).not.toBeNull();
    expect(invalid).not.toEqual(border);
    expect([edge(0), edge(2), edge(3), edge(5)]).toEqual([border, border, invalid, invalid]);
    await view.user.keyboard("{Tab}{Tab}");
    const focused = edge(1);
    expect(focused).not.toEqual(border);
    expect([edge(0), edge(2)]).toEqual([focused, focused]);
  });

  it("a tall field on cells is a solid fill in every state, with a line over it when focused or invalid", async () => {
    const view = await mount(
      column(
        h(Input, { "aria-label": "Name", defaultValue: "abc" }),
        h(Input, { "aria-label": "Code", isInvalid: true, defaultValue: "def" }),
        elsewhere,
      ),
      THEME,
    );
    // The edge column carries the border line; the fourth column is inside it.
    const edge = (row: number): unknown => view.cellAt(row, 0).background;
    const inside = (row: number): unknown => view.cellAt(row, 3).background;
    const fill = inside(1);
    expect([edge(0), edge(1), edge(2)]).toEqual([fill, fill, fill]);
    expect([edge(3), edge(4)]).toEqual([inside(4), inside(4)]);
    const line = (row: number): unknown => view.cellAt(row, 0).foreground;
    expect(line(4)).not.toEqual(edge(4));
    await view.user.keyboard("{Tab}{Tab}");
    expect([edge(0), edge(1), edge(2)]).toEqual([inside(1), inside(1), inside(1)]);
    expect(line(1)).not.toEqual(edge(1));
  });

  it("a field's Group is the three-row box: the steppers sit on the text row and a click on one steps", async () => {
    const view = await mount(column(stepper(), h("text", null, "after")));
    const value = view.getByText("7");
    expect(value.row).toBe(1);
    expect(view.getByText("+").row).toBe(1);
    expect(view.getByText("-").row).toBe(1);
    expect(view.getByText("after").row).toBe(3);
    await view.user.press(view.getByText("+"));
    expect(inputProps().value).toBe("8");
    expect(getFocused()?.kind).toBe("input");
  });

  it("a click on the padding row of a tall Group focuses its input", async () => {
    const view = await mount(column(h("text", null, "above"), stepper()));
    // The box is rows 1 to 3 with its text on row 2.
    await view.user.pointer({ row: 3, column: 12, action: "click" });
    expect(getFocused()?.kind).toBe("input");
  });

  it("the border, the focus ring and the invalid ring are drawn by the Group, around the steppers too", async () => {
    const view = await mount(column(stepper(), stepper({ isInvalid: true }), elsewhere), THEME);
    const edge = (row: number): unknown => view.cellAt(row, 0).foreground;
    const border = edge(1);
    const invalid = edge(4);
    expect(border).not.toBeNull();
    expect(invalid).not.toEqual(border);
    expect([edge(0), edge(2), edge(3), edge(5)]).toEqual([border, border, invalid, invalid]);
    // The ring is at the edges of the group, outside both steppers.
    expect(view.frame().split("\n")[1]).toMatch(/^│ +- +7 +\+ +│$/u);
    await view.user.keyboard("{Tab}{Tab}");
    const focused = edge(1);
    expect(focused).not.toEqual(border);
    expect([edge(0), edge(2)]).toEqual([focused, focused]);
  });

  it("a small Group is one row and makes its input one row", async () => {
    const view = await mount(column(stepper({ size: "small" }), h("text", null, "after")));
    expect(view.getByText("7").row).toBe(0);
    expect(view.getByText("+").row).toBe(0);
    expect(view.getByText("after").row).toBe(1);
  });

  it("a Group with its own className draws no box, so its input keeps its own", async () => {
    const view = await mount(
      column(
        h(
          NumberField,
          { "aria-label": "Amount", defaultValue: 7 },
          h(Group, { className: "flex" }, h(Input), h(Button, { slot: "increment" })),
        ),
        h("text", null, "after"),
      ),
      THEME,
    );
    expect(view.getByText("after").row).toBe(3);
    // The input's own ring, not the group's: the button is outside it.
    expect(view.cellAt(1, 0).foreground).not.toBeNull();
    expect(view.cell("+").foreground).not.toEqual(view.cellAt(1, 0).foreground);
  });

  it("the clear button of a SearchField sits on the text row of the tall box and clears on a click", async () => {
    const view = await mount(
      column(
        h(
          SearchField,
          { "aria-label": "Search", defaultValue: "kitty" },
          h(Group, null, h(Input), h(Button, null, "x")),
        ),
        h("text", null, "after"),
      ),
    );
    expect(view.getByText("kitty").row).toBe(1);
    expect(view.getByText("x").row).toBe(1);
    expect(view.getByText("after").row).toBe(3);
    await view.user.press(view.getByText("x"));
    expect(inputProps().value).toBe("");
  });

  it("a DateInput is three rows tall, and one row at the small size", async () => {
    const view = await mount(
      column(
        h(DateField, { "aria-label": "Start", defaultValue: day }, h(DateInput)),
        h("text", null, "between"),
        h(DateField, { "aria-label": "End", defaultValue: day }, h(DateInput, { size: "small" })),
        h("text", null, "after"),
      ),
    );
    expect(view.getByText("between").row).toBe(3);
    expect(view.getByText("after").row).toBe(5);
    expect(view.frame().split("\n")[1]).toContain("2026");
  });

  it("a Select trigger is a three-row field as tall as an Input, with what follows the value at the right edge", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-row w-[50ch]" },
        h(
          "view",
          { className: "flex flex-col w-[24ch]" },
          select(),
          h("text", null, "below select"),
        ),
        h(
          "view",
          { className: "flex flex-col w-[24ch]" },
          h(Input, { "aria-label": "Name", defaultValue: "name" }),
          h("text", null, "below input"),
        ),
      ),
    );
    const value = view.getByText("Select an item");
    expect(value.row).toBe(1);
    expect(view.getByText("name").row).toBe(1);
    expect(view.getByText("below select").row).toBe(view.getByText("below input").row);
    expect(view.getByText("below select").row).toBe(3);
    // Two cells of padding, the value, then the arrow two cells before the end of the 24-cell trigger.
    // The focus ring draws its edge lines in the first and last of those cells.
    expect(view.frame().split("\n")[1]?.replaceAll("│", " ")).toMatch(
      /^ {2}Select an item {5}v {2}/u,
    );
  });

  it("an invalid Select rings its trigger like an invalid Input", async () => {
    const view = await mount(
      column(
        select(),
        h(
          Select,
          { "aria-label": "Colour", isInvalid: true },
          h(Button, null, h(SelectValue)),
          h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "red" }, "Red"))),
        ),
        h(Input, {
          "aria-label": "Code",
          isInvalid: true,
          defaultValue: "abc",
        }),
      ),
      THEME,
    );
    const edge = (row: number): unknown => view.cellAt(row, 0).foreground;
    expect(edge(4)).not.toEqual(edge(1));
    expect([edge(3), edge(4), edge(5)]).toEqual([edge(7), edge(7), edge(7)]);
  });

  it("a Select trigger opens from a click on its padding row", async () => {
    const view = await mount(column(h("text", null, "above"), select()));
    // The trigger is rows 1 to 3 with its value on row 2.
    await view.user.pointer({ row: 3, column: 24, action: "click" });
    expect(view.getByText("Apple").text).toContain("Apple");
  });

  it("a size on the Select's trigger Button sizes the trigger", async () => {
    const view = await mount(
      column(
        h(
          Select,
          { "aria-label": "Fruit" },
          h(Button, { size: "small" }, h(SelectValue)),
          h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple"))),
        ),
        h("text", null, "after"),
      ),
    );
    expect(view.getByText("after").row).toBe(1);
  });

  it("a small Select is one row, and a className function on its Button replaces the field styling", async () => {
    const small = await mount(column(select({ size: "small" }), h("text", null, "after")));
    expect(small.getByText("after").row).toBe(1);
    await small.unmount();
    const own = await mount(column(select({ className: () => "flex" }), h("text", null, "after")));
    expect(own.getByText("after").row).toBe(1);
    await own.unmount();
    // A string adds to the field's look, which keeps its three rows.
    const added = await mount(
      column(
        h(
          Select,
          { "aria-label": "Fruit" },
          h(Button, { className: "flex" }, h(SelectValue)),
          h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple"))),
        ),
        h("text", null, "after"),
      ),
    );
    expect(added.getByText("after").row).toBe(3);
  });
});
