import { createElement as h, type ReactElement } from "react";
import { CalendarDate } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { DateField, DateInput } from "../../src/components/date-field/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { ListBox } from "../../src/components/list-box/list-box.ts";
import { ListBoxItem } from "../../src/components/list-box/list-box-item.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { Popover } from "../../src/components/popover/popover.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { Keyboard } from "../../src/components/keyboard/keyboard.ts";
import { TextArea } from "../../src/components/text-area/text-area.ts";
import { mount, unmountAll } from "./support.ts";

const THEME = {
  painted: true,
  tailwind: {
    theme:
      "@theme { --color-primary: #0000ff; --color-primary-foreground: #ffff00; --color-destructive: #ff0000; --color-destructive-foreground: #00ffff; --color-ring: #00ff00; --color-ring-foreground: #000000; --color-muted-foreground: #777777; --color-success: #00aa00; }",
  },
} as const;

const column = (...children: ReactElement[]): ReactElement =>
  h("view", { className: "flex flex-col w-[30ch]" }, ...children);

const smallSelect = (isInvalid: boolean): ReactElement =>
  h(
    Select,
    { "aria-label": "Fruit", size: "small", isInvalid },
    h(Button, null, h(SelectValue)),
    h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "apple" }, "Apple"))),
  );

describe("focus and state colours on filled controls on cells", () => {
  afterEach(unmountAll);

  it("rings a filled button in the fill's text colour", async () => {
    const view = await mount(
      column(h(Button, null, "Go"), h(Button, { variant: "destructive" }, "Drop")),
      THEME,
    );
    await view.user.keyboard("{Tab}");
    expect(view.cellAt(0, 0).foreground).toEqual(view.cell("Go").foreground);
    await view.user.keyboard("{Tab}");
    const drop = view.cellAt(Number(view.getByText("Drop").row), 0);
    expect(drop.foreground).toEqual(view.cell("Drop").foreground);
  });

  it("gives a coloured child of a focused one-row button the focus fill's text colour", async () => {
    const view = await mount(
      column(
        h(
          Button,
          { size: "small" },
          h("span", { className: "text-success" }, "ready"),
          h("span", null, "label"),
          h(Keyboard, null, "k"),
        ),
        h(Button, { size: "small" }, "Next"),
      ),
      THEME,
    );
    const green = view.cell("ready").foreground;
    await view.user.keyboard("{Tab}");
    expect(view.cell("ready").foreground).not.toEqual(green);
    expect(view.cell("ready").foreground).toEqual(view.cell("label").foreground);
    expect(view.cell("k").background).toEqual(view.cell("label").background);
    await view.user.keyboard("{Tab}");
    expect(view.cell("ready").foreground).toEqual(green);
  });

  it("marks the edited part of a small date field and keeps the others in the box's colour", async () => {
    const view = await mount(
      column(
        h(
          DateField,
          { "aria-label": "Start", defaultValue: new CalendarDate(2026, 6, 10) },
          h(DateInput, { size: "small" }),
        ),
      ),
      THEME,
    );
    await view.user.keyboard("{Tab}");
    const month = view.cell("6");
    const day = view.cell("10");
    expect(month.background).not.toEqual(day.background);
    expect(month.foreground).toEqual(day.background);
    expect(day.foreground).not.toEqual(day.background);
  });

  it("keeps the steppers of a focused small group readable on its fill", async () => {
    const view = await mount(
      column(
        h(
          NumberField,
          { "aria-label": "Amount", defaultValue: 7 },
          h(
            Group,
            { size: "small" },
            h(Button, { slot: "decrement" }),
            h(Input),
            h(Button, { slot: "increment" }),
          ),
        ),
      ),
      THEME,
    );
    await view.user.keyboard("{Tab}");
    expect(view.cell("+").background).toEqual(view.cell("7").background);
    expect(view.cell("+").foreground).toEqual(view.cell("7").foreground);
  });

  it.each([
    ["Input", Input],
    ["TextArea", TextArea],
  ])("writes the placeholder of a filled small %s in the fill's colour", async (_name, Field) => {
    const view = await mount(
      column(
        h(Field, { "aria-label": "Invalid", size: "small", isInvalid: true, placeholder: "bad" }),
        h(Field, { "aria-label": "Focused", size: "small", placeholder: "now" }),
        h(Field, { "aria-label": "Resting", size: "small", placeholder: "rest" }),
      ),
      THEME,
    );
    const resting = view.cell("rest").foreground;
    // The first field starts with the focus, so this one is invalid and focused at once.
    expect(view.cell("bad").foreground).not.toEqual(resting);
    await view.user.keyboard("{Tab}");
    expect(view.cell("now").foreground).not.toEqual(resting);
  });

  it("fills the trigger of an invalid small Select", async () => {
    const view = await mount(column(smallSelect(false), smallSelect(true)), THEME);
    expect(view.cellAt(1, 1).background).not.toEqual(view.cellAt(0, 1).background);
  });
});
