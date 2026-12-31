import { createElement as h, type ReactElement } from "react";
import { CalendarDate, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { ColorField, type ColorFieldProps } from "../../src/components/color-field/index.ts";
import {
  ColorSwatchPicker,
  ColorSwatchPickerItem,
} from "../../src/components/color-swatch-picker/index.ts";
import { ColorSwatch } from "../../src/components/color-swatch/index.ts";
import { DateField, DateInput } from "../../src/components/date-field/index.ts";
import { DatePicker } from "../../src/components/date-picker/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { Form } from "../../src/components/form/index.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { instanceOfHandle } from "../../src/react/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const MESSAGE = "Please fill out this field.";

const dateField = (props: { isRequired?: boolean; value?: DateValue } = {}): ReactElement =>
  h(
    "view",
    { className: "flex-col" },
    h(
      DateField<DateValue>,
      {
        "aria-label": "Date",
        isRequired: props.isRequired === true,
        ...(props.value === undefined ? {} : { defaultValue: props.value }),
      },
      h(DateInput),
      h(Button, { slot: "increment" }),
      h(Button, { slot: "decrement" }),
      h(FieldError),
    ),
    h(Button, null, "after"),
  );

const hexField = (props: ColorFieldProps = {}): ReactElement =>
  h(
    "view",
    { className: "flex-col" },
    h(ColorField, { "aria-label": "Colour", ...props }, h(Input), h(FieldError)),
    h(Button, null, "after"),
  );

const focused = (): unknown => {
  const handle = getFocused();
  return handle === null ? null : instanceOfHandle(handle)?.props["aria-label"];
};

const textbox = (view: Mounted): string | null =>
  view.accessibility().nodes.find((node) => node.role === "textbox")?.value ?? null;

describe("required date field", () => {
  afterEach(unmountAll);

  it("shows no error for tabbing through it", async () => {
    const view = await mount(dateField({ isRequired: true }), { columns: 60, rows: 12 });
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
    expect(view.frame()).not.toContain(MESSAGE);
  });

  it("shows the error once a part was typed and cleared again", async () => {
    const view = await mount(dateField({ isRequired: true }), { columns: 60, rows: 12 });
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("1");
    await view.user.keyboard("{Shift>}{Tab}{/Shift}");
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{Backspace}");
    await view.user.keyboard("{Tab}{Tab}{Tab}");
    expect(view.frame()).toContain(MESSAGE);
  });

  it("steps the part that held focus last from its stepper buttons", async () => {
    const view = await mount(dateField({ value: new CalendarDate(2026, 3, 10) }), {
      columns: 60,
      rows: 12,
    });
    // Month, day, year: the year holds focus last.
    await view.user.keyboard("{Tab}{Tab}{Tab}");
    await view.user.press(view.getByRole("button", { name: "Increase" }));
    await view.user.press(view.getByRole("button", { name: "Increase" }));
    await view.user.press(view.getByRole("button", { name: "Decrease" }));
    expect(view.frame()).toContain("3/10/2027");
    expect(focused()).toBe("Year");
  });
});

describe("required date picker", () => {
  afterEach(unmountAll);

  it("reports a date left unfinished", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(
          DatePicker<DateValue>,
          { "aria-label": "Date", isRequired: true },
          h(Group, null, h(DateInput)),
          h(FieldError),
        ),
        h(Button, null, "after"),
      ),
      { columns: 60, rows: 12 },
    );
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("1");
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
    expect(view.frame()).toContain(MESSAGE);
  });
});

describe("hex colour field", () => {
  afterEach(unmountAll);

  it("leaves the colour alone for Shift with Home or End, which select text", async () => {
    const view = await mount(hexField({ defaultValue: "#336699" }), { columns: 40, rows: 8 });
    await view.user.keyboard("{Shift>}{Home}{End}{/Shift}");
    expect(textbox(view)).toBe("#336699");
  });

  it("goes to the ends with End and Home, and steps with the page keys and the wheel", async () => {
    const view = await mount(hexField({ defaultValue: "#000010" }), { columns: 40, rows: 8 });
    await view.user.keyboard("{End}");
    expect(textbox(view)).toBe("#FFFFFF");
    await view.user.keyboard("{Home}");
    expect(textbox(view)).toBe("#000000");
    await view.user.keyboard("{PageUp}{PageUp}{PageDown}");
    expect(textbox(view)).toBe("#000001");
    // One notch, however many reports, is one step; up is more, as in a NumberField.
    await view.user.scroll(view.getByRole("textbox"), -2);
    expect(textbox(view)).toBe("#000002");
  });

  it("asks for a value after a required one is emptied, not after tabbing through", async () => {
    const view = await mount(hexField({ isRequired: true }), { columns: 60, rows: 10 });
    await view.user.keyboard("{Tab}");
    expect(view.frame()).not.toContain(MESSAGE);
    await view.user.keyboard("{Shift>}{Tab}{/Shift}");
    await view.user.keyboard("a");
    await view.user.keyboard("{Backspace}");
    await view.user.keyboard("{Tab}");
    expect(view.frame()).toContain(MESSAGE);
  });
});

describe("colour swatches", () => {
  afterEach(unmountAll);

  const colors = ["#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff", "#00ffff"];

  it("moves up and down by row when the swatches wrap", async () => {
    const view = await mount(
      h(
        ColorSwatchPicker,
        { "aria-label": "Colour" },
        ...colors.map((color) => h(ColorSwatchPickerItem, { key: color, color })),
      ),
      // Three swatches of five cells to a row.
      { columns: 15, rows: 10 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    const second = focused();
    await view.user.keyboard("{ArrowDown}");
    const below = focused();
    await view.user.keyboard("{ArrowRight}{ArrowUp}");
    expect(focused()).not.toBe(second);
    await view.user.keyboard("{ArrowLeft}");
    expect(focused()).toBe(second);
    await view.user.keyboard("{ArrowDown}");
    expect(focused()).toBe(below);
  });

  it("checks a translucent swatch across its whole width", async () => {
    const view = await mount(h(ColorSwatch, { color: "#ff000080", className: "w-full" }), {
      columns: 80,
      rows: 3,
      painted: true,
    });
    expect(view.cellAt(0, 70).background).not.toEqual(view.cellAt(0, 71).background);
  });

  it("moves down into a shorter centred row", async () => {
    const view = await mount(
      h(
        ColorSwatchPicker,
        { "aria-label": "Colour", className: "justify-center" },
        ...colors.slice(0, 5).map((color) => h(ColorSwatchPickerItem, { key: color, color })),
      ),
      { columns: 15, rows: 10 },
    );
    await view.user.keyboard("{Tab}");
    const first = focused();
    await view.user.keyboard("{ArrowDown}");
    expect(focused()).not.toBe(first);
  });

  it("shows a translucent colour over two shades", async () => {
    const view = await mount(h(ColorSwatch, { color: "#ff000080" }), {
      columns: 10,
      rows: 3,
      painted: true,
    });
    expect(view.cellAt(0, 0).background).not.toEqual(view.cellAt(0, 1).background);
  });
});

describe("the wheel over a focused ColorField", () => {
  afterEach(unmountAll);

  it("takes a channel down when turned down", async () => {
    const view = await mount(
      hexField({ channel: "red", defaultValue: "#100000", autoFocus: true }),
      {
        columns: 40,
        rows: 8,
      },
    );
    await view.user.scroll(view.getByRole("spinbutton"), 1);
    expect(view.accessibility().nodes.find((node) => node.role === "spinbutton")?.value).toBe("15");
  });
});

describe("a ColorField in a Form", () => {
  afterEach(unmountAll);

  const form = (sent: unknown[], props: ColorFieldProps): ReactElement =>
    h(
      Form,
      { onSubmit: (event: { data: unknown }) => sent.push(event.data) },
      h(ColorField, { "aria-label": "Colour", name: "colour", ...props }, h(Input), h(FieldError)),
      h(Button, { type: "submit" }, "Send"),
    );

  it.each([undefined, "red"] as const)("blocks while required and empty (%s)", async (channel) => {
    const sent: unknown[] = [];
    const view = await mount(form(sent, { isRequired: true, ...(channel ? { channel } : {}) }), {
      columns: 60,
      rows: 8,
    });
    await view.user.press(view.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([]);
    expect(view.frame()).toContain(MESSAGE);
  });

  it.each([
    [undefined, "#336699"],
    ["red", "51"],
  ] as const)("submits its value (%s)", async (channel, value) => {
    const sent: unknown[] = [];
    const props: ColorFieldProps = { defaultValue: "#336699", ...(channel ? { channel } : {}) };
    const view = await mount(form(sent, props), { columns: 60, rows: 8 });
    await view.user.press(view.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([{ colour: value }]);
  });
});
