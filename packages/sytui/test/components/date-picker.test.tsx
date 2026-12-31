import { createElement as h, type ReactElement } from "react";
import { CalendarDate, CalendarDateTime, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Calendar } from "../../src/components/calendar/index.ts";
import { Dialog } from "../../src/components/dialog/dialog.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form, type FormSubmitEvent } from "../../src/components/form/form.ts";
import { Label } from "../../src/components/label/label.ts";
import { Group } from "../../src/components/group/group.ts";
import { Popover } from "../../src/components/popover/popover.ts";
import { Text } from "../../src/components/text/text.ts";
import { DatePicker, type DatePickerProps } from "../../src/components/date-picker/index.ts";
import {
  calendarParts,
  firstLine,
  focusedDay,
  inLocale,
  input,
  nodesOf,
  pressText,
} from "./picker-support.ts";
import doc from "../../../../showcase/src/docs/date-picker/date-picker.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { instanceOfHandle } from "../../src/react/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const picker = (props: Partial<DatePickerProps<DateValue>> = {}, size?: "small"): ReactElement =>
  h(
    DatePicker<DateValue>,
    { "aria-label": "Date", ...props },
    h(
      Group,
      { className: "flex", ...(size === undefined ? {} : { size }) },
      input(),
      h(Button, null, "v"),
    ),
    h(Text, { slot: "description" }, "Pick one"),
    h(FieldError),
    h(Popover, null, h(Dialog, null, h(Calendar, null, ...calendarParts()))),
  );

const june10 = new CalendarDate(2026, 6, 10);
const SIZE = { columns: 50, rows: 30 };

/** The colours of a disabled picker's date and chevron. */
async function disabledColours(isInvalid: boolean): Promise<unknown[]> {
  const props = { defaultValue: june10, isDisabled: true, isInvalid };
  const view = await mount(picker(props, "small"), { ...SIZE, painted: true });
  const found = [view.cell("2026").foreground, view.cell("v").foreground];
  await unmountAll();
  return found;
}

describe("DatePicker", () => {
  afterEach(unmountAll);

  it("matches its doc module", async () => {
    const checked = await checkDoc(
      doc,
      new URL("../../../../showcase/src/docs/date-picker/date-picker.doc.tsx", import.meta.url)
        .pathname,
    );
    expect(checked.size).toBeGreaterThan(0);
  });

  it("mutes its date and chevron when disabled, also while invalid", async () => {
    expect(await disabledColours(true)).toEqual(await disabledColours(false));
  });

  it("opens on Alt+ArrowDown, focuses the date, and Escape restores focus to the segment", async () => {
    const view = await mount(picker({ defaultValue: june10 }), SIZE);
    expect(firstLine(view)).toBe("[6]/10/2026");
    await view.user.keyboard("{Alt+ArrowDown}");
    view.getByRole("dialog");
    expect(focusedDay(view)).toBe("10");
    await view.user.keyboard("{Escape}");
    expect(view.queryByRole("dialog")).toBeNull();
    expect(firstLine(view)).toBe("[6]/10/2026");
  });

  it("commits a chosen date and closes", async () => {
    const seen: string[] = [];
    const view = await mount(
      picker({ defaultValue: june10, onChange: (value) => seen.push(String(value)) }),
      SIZE,
    );
    await view.user.keyboard("{Alt+ArrowDown}");
    await view.user.keyboard("{ArrowRight}");
    await view.user.keyboard("{Enter}");
    expect(seen).toEqual(["2026-06-11"]);
    expect(view.queryByRole("dialog")).toBeNull();
  });

  it("submits the ISO value in a form", async () => {
    let data: FormSubmitEvent["data"] = {};
    const view = await mount(
      h(
        Form,
        { onSubmit: (event) => (data = { ...event.data }) },
        picker({ name: "day", defaultValue: june10 }),
        h(Button, { type: "submit" }, "Go"),
      ),
      SIZE,
    );
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Enter}");
    expect(data).toEqual({ day: "2026-06-10" });
  });

  it("names the button and the dialog 'Calendar' plus the Label although aria-labelledby holds the button's own id", async () => {
    const view = await mount(
      h(
        DatePicker<DateValue>,
        { defaultValue: june10 },
        h(Label, null, "Date"),
        h(Group, { className: "flex" }, input(), h(Button, null, "v")),
        h(Popover, null, h(Dialog, null, h(Calendar, null, ...calendarParts()))),
      ),
      SIZE,
    );
    expect(view.getByRole("button", { name: "Calendar Date" })).toMatchObject({
      role: "button",
      name: "Calendar Date",
    });
    await view.user.keyboard("{Alt+ArrowDown}");
    expect(view.getByRole("dialog", { name: "Calendar Date" })).toMatchObject({
      role: "dialog",
      name: "Calendar Date",
    });
  });

  it("orders segments by locale", async () => {
    const view = await mount(inLocale("de-DE", picker({ defaultValue: june10 })), SIZE);
    expect(firstLine(view)).toBe("[10].6.2026");
  });
});

const focusedRole = (): unknown => {
  const handle = getFocused();
  return handle === null ? null : instanceOfHandle(handle)?.props.role;
};
const dateTime = new CalendarDateTime(2026, 6, 10, 14, 30);
const spinbuttons = (view: Mounted): Record<string, string | null> =>
  Object.fromEntries(nodesOf(view, "spinbutton").map((node) => [node.name, node.value]));

describe("DatePicker behaviour", () => {
  afterEach(unmountAll);

  describe("pointer", () => {
    it("opens from the button and chooses a day by pressing it", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({ defaultValue: june10, onChange: (value) => seen.push(String(value)) }),
        SIZE,
      );
      // Focus the button first: the bracket marking the focused segment would shift it under the pointer.
      await view.user.keyboard("{Tab}{Tab}{Tab}");
      await view.user.press(view.getByRole("button", { name: "Calendar Date" }));
      view.getByRole("dialog");
      await pressText(view, "15");
      expect(seen).toEqual(["2026-06-15"]);
      expect(view.queryByRole("dialog")).toBeNull();
      expect(firstLine(view)).toContain("6/15/2026");
    });

    it("Escape after a pointer open returns focus to the button", async () => {
      const view = await mount(picker({ defaultValue: june10 }), SIZE);
      await view.user.keyboard("{Tab}{Tab}{Tab}");
      await view.user.press(view.getByRole("button", { name: "Calendar Date" }));
      view.getByRole("dialog");
      await view.user.keyboard("{Escape}");
      expect(view.queryByRole("dialog")).toBeNull();
      expect(focusedRole()).toBe("button");
    });

    it("pages the calendar with the next button without committing", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({ defaultValue: june10, onChange: (value) => seen.push(String(value)) }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await pressText(view, ">");
      expect(view.frame()).toContain("July 2026");
      expect(seen).toEqual([]);
      view.getByRole("dialog");
    });

    it("does not choose an unavailable day", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({
          defaultValue: june10,
          isDateUnavailable: (date) => date.day === 15,
          onChange: (value) => seen.push(String(value)),
        }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await pressText(view, "15");
      expect(seen).toEqual([]);
      view.getByRole("dialog");
    });

    it("presses the Label to focus the first segment", async () => {
      const view = await mount(
        h(
          DatePicker<DateValue>,
          { defaultValue: june10 },
          h(Label, null, "Birthday"),
          h(Group, { className: "flex" }, input(), h(Button, null, "v")),
          h(Popover, null, h(Dialog, null, h(Calendar, null, ...calendarParts()))),
        ),
        SIZE,
      );
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
      expect(firstLine(view)).toBe("6/10/2026");
      await pressText(view, "Birthday");
      expect(firstLine(view)).toBe("[6]/10/2026");
    });
  });

  describe("RTL", () => {
    it("he-IL: the date reads day.month.year and the dialog is named in Hebrew", async () => {
      const view = await mount(inLocale("he-IL", picker({ defaultValue: june10 })), SIZE);
      expect(firstLine(view)).toContain("10].6.2026");
      view.getByRole("button", { name: "לוח שנה Date" });
      await view.user.keyboard("{Alt+ArrowDown}");
      view.getByRole("dialog", { name: "לוח שנה Date" });
      expect(focusedDay(view)).toBe("10");
      await view.user.keyboard("{ArrowLeft}{Enter}");
      // The button follows the date, so it stands at its left.
      expect(firstLine(view)).toMatch(/^\S +\[11\]\.6\.2026$/u);
    });
  });

  describe("validation", () => {
    it("shows a value beyond maxValue live with validationBehavior aria", async () => {
      const view = await mount(
        picker({
          defaultValue: new CalendarDate(2026, 6, 20),
          maxValue: june10,
          validationBehavior: "aria",
        }),
        { columns: 60, rows: 20 },
      );
      expect(view.frame()).toContain("Value must be 6/10/2026 or earlier.");
    });

    it("shows a value before minValue live with validationBehavior aria", async () => {
      const view = await mount(
        picker({
          defaultValue: new CalendarDate(2026, 6, 1),
          minValue: june10,
          validationBehavior: "aria",
        }),
        { columns: 60, rows: 20 },
      );
      expect(view.frame()).toContain("Value must be 6/10/2026 or later.");
    });

    it("flags an unavailable value", async () => {
      const view = await mount(
        picker({
          defaultValue: june10,
          isDateUnavailable: (date) => date.day === 10,
          validationBehavior: "aria",
        }),
        { columns: 60, rows: 20 },
      );
      expect(view.frame()).toContain("Selected date unavailable.");
    });

    it("uses the custom validate", async () => {
      const view = await mount(
        picker({
          defaultValue: june10,
          validate: () => "Not on a Wednesday",
          validationBehavior: "aria",
        }),
        { columns: 60, rows: 20 },
      );
      expect(view.frame()).toContain("Not on a Wednesday");
    });

    it("native: holds the error back, then shows it and blocks the submit", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        h(
          Form,
          { onSubmit: (event) => submitted.push(event.data) },
          picker({ name: "day", defaultValue: new CalendarDate(2026, 6, 20), maxValue: june10 }),
          h(Button, { type: "submit" }, "Go"),
        ),
        { columns: 60, rows: 20 },
      );
      expect(view.frame()).not.toContain("Value must be");
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Enter}");
      expect(submitted).toEqual([]);
      expect(view.frame()).toContain("Value must be 6/10/2026 or earlier.");
      expect(firstLine(view)).toContain("[6]");
    });

    it("keeps a server error through submits that edited nothing", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        h(
          Form,
          { validationErrors: { day: "Taken" }, onSubmit: (event) => submitted.push(event.data) },
          picker({ name: "day", defaultValue: june10 }),
          h(Button, { type: "submit" }, "Go"),
        ),
        SIZE,
      );
      // Through the segments and the calendar button on to the submit button.
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Enter}");
      await view.user.press(view.getByRole("button", { name: "Go" }));
      expect(submitted).toEqual([]);
      expect(view.frame()).toContain("Taken");
    });

    it("shows the server's errors under its name", async () => {
      const view = await mount(
        h(
          Form,
          { validationErrors: { day: "Taken" } },
          picker({ name: "day", defaultValue: june10 }),
        ),
        SIZE,
      );
      expect(view.frame()).toContain("Taken");
    });
  });

  describe("time", () => {
    it("minute granularity adds hour, minute and AM/PM segments", async () => {
      const view = await mount(
        picker({ defaultValue: dateTime, granularity: "minute", hourCycle: 12 }),
        SIZE,
      );
      expect(Object.keys(spinbuttons(view))).toEqual([
        "Month",
        "Day",
        "Year",
        "Hour",
        "Minute",
        "AM/PM",
      ]);
      expect(firstLine(view)).toContain("2:30");
    });

    it("hour granularity has no minutes and hourCycle 24 no AM/PM", async () => {
      const view = await mount(
        picker({ defaultValue: dateTime, granularity: "hour", hourCycle: 24 }),
        SIZE,
      );
      expect(Object.keys(spinbuttons(view))).toEqual(["Month", "Day", "Year", "Hour"]);
    });

    it("second granularity shows seconds", async () => {
      const view = await mount(
        picker({ defaultValue: dateTime, granularity: "second", hourCycle: 24 }),
        { columns: 60, rows: 20 },
      );
      expect(firstLine(view)).toContain("14:30:00");
    });

    it("a chosen day keeps the time of the value", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({
          defaultValue: dateTime,
          granularity: "minute",
          hourCycle: 24,
          onChange: (value) => seen.push(String(value)),
        }),
        { columns: 60, rows: 20 },
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await view.user.keyboard("{ArrowRight}{Enter}");
      expect(seen).toEqual(["2026-06-11T14:30:00"]);
    });

    it("with no value, a chosen day commits with the time of the placeholder", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({
          placeholderValue: new CalendarDateTime(2026, 6, 10),
          granularity: "minute",
          hourCycle: 24,
          onChange: (value) => seen.push(String(value)),
        }),
        { columns: 60, rows: 20 },
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await view.user.keyboard("{Enter}");
      expect(seen).toEqual(["2026-06-10T00:00:00"]);
    });

    it("typing in the hour segment commits a date time", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({
          defaultValue: dateTime,
          granularity: "minute",
          hourCycle: 24,
          onChange: (value) => seen.push(String(value)),
        }),
        { columns: 60, rows: 20 },
      );
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
      await view.user.keyboard("9");
      expect(seen.at(-1)).toBe("2026-06-10T09:30:00");
    });
  });

  describe("disabled and read-only", () => {
    it("disabled: the button and Alt+ArrowDown do not open the popover", async () => {
      const view = await mount(picker({ defaultValue: june10, isDisabled: true }), SIZE);
      await view.user.keyboard("{Alt+ArrowDown}");
      expect(view.queryByRole("dialog")).toBeNull();
      const button = nodesOf(view, "button").find((node) => node.name === "Calendar Date");
      expect(button?.state.disabled).toBe(true);
    });

    it("read-only: segments take focus, nothing opens and a key does not change the value", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({ defaultValue: june10, isReadOnly: true, onChange: (v) => seen.push(String(v)) }),
        SIZE,
      );
      expect(firstLine(view)).toBe("[6]/10/2026");
      await view.user.keyboard("{Alt+ArrowDown}");
      await view.user.keyboard("{ArrowUp}");
      expect(view.queryByRole("dialog")).toBeNull();
      expect(seen).toEqual([]);
      expect(firstLine(view)).toBe("[6]/10/2026");
    });
  });

  describe("controlled", () => {
    it("isOpen with onOpenChange: the picker asks and the parent decides", async () => {
      const asked: boolean[] = [];
      const view = await mount(
        picker({ defaultValue: june10, isOpen: false, onOpenChange: (open) => asked.push(open) }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      expect(asked).toEqual([true]);
      expect(view.queryByRole("dialog")).toBeNull();
    });

    it("isOpen true shows the popover and Escape asks to close", async () => {
      const asked: boolean[] = [];
      const view = await mount(
        picker({ defaultValue: june10, isOpen: true, onOpenChange: (open) => asked.push(open) }),
        SIZE,
      );
      view.getByRole("dialog");
      await view.user.keyboard("{Escape}");
      expect(asked).toEqual([false]);
    });

    it("a controlled value shows and is only changed through onChange", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({ value: june10, onChange: (value) => seen.push(String(value)) }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await view.user.keyboard("{ArrowRight}{Enter}");
      expect(seen).toEqual(["2026-06-11"]);
      expect(firstLine(view)).toBe("[6]/10/2026");
    });

    it("re-renders with a new value", async () => {
      const view = await mount(picker({ value: june10 }), SIZE);
      await view.rerender(picker({ value: new CalendarDate(2026, 7, 4) }));
      expect(firstLine(view)).toBe("[7]/4/2026");
    });

    it("shouldCloseOnSelect false keeps the popover open", async () => {
      const view = await mount(picker({ defaultValue: june10, shouldCloseOnSelect: false }), SIZE);
      await view.user.keyboard("{Alt+ArrowDown}");
      await view.user.keyboard("{ArrowRight}{Enter}");
      view.getByRole("dialog");
      expect(firstLine(view)).toContain("6/11/2026");
    });
  });
});

describe("DatePicker calendar on cells", () => {
  it("takes one row per week, so it does not cover the field", async () => {
    const view = await mount(picker({ defaultValue: june10 }), { columns: 80, rows: 24 });
    await view.user.keyboard("{Tab}{Tab}{Tab}");
    await view.user.press(view.getByRole("button", { name: "Calendar Date" }));
    view.getByRole("dialog");
    const lines = view.frame().split("\n");
    const rowOf = (text: RegExp): number => lines.findIndex((line) => text.test(line));
    expect(rowOf(/14 +15 +16/)).toBe(rowOf(/ 7 +8 +9/) + 1);
    expect(view.frame()).toContain("6/10/2026");
  });
});

describe("Group inside a picker popover", () => {
  it("does not take the field's identity", async () => {
    const view = await mount(
      h(
        DatePicker<DateValue>,
        { "aria-label": "Date", defaultOpen: true },
        h(Group, null, input()),
        h(Popover, null, h(Dialog, null, h(Group, null, h("text", null, "inside")))),
      ),
      SIZE,
    );
    expect(view.frame()).toContain("inside");
  });
});

describe("a picker calendar taller than the room below the field", () => {
  afterEach(unmountAll);

  it.each([
    ["cell", { columns: 80, rows: 16 }],
    ["kitty", { columns: 80, rows: 24 }],
  ] as const)("scrolls the focused day into view (%s)", async (renderer, size) => {
    const view = await mount(picker({ defaultValue: new CalendarDate(2026, 8, 30) }), {
      renderer,
      ...size,
    });
    const onScreen = (): boolean => view.focused()?.bounds !== null;
    await view.user.keyboard("{Alt+ArrowDown}");
    expect(view.focused()?.name).toContain("August 30");
    expect(onScreen()).toBe(true);
    for (let week = 0; week < 5; week += 1) await view.user.keyboard("{ArrowUp}");
    expect(view.focused()?.name).toContain("July 26");
    expect(onScreen()).toBe(true);
    await view.user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(view.focused()?.name).toContain("August 30");
    expect(onScreen()).toBe(true);
  });
});

describe("a picker calendar in a low window on the pixel route", () => {
  afterEach(unmountAll);

  it("shows its whole month, weekday names and all, below the field", async () => {
    const view = await mount(picker({ defaultValue: new CalendarDate(2026, 8, 30) }), {
      renderer: "kitty",
      columns: 80,
      rows: 24,
    });
    await view.user.keyboard("{Alt+ArrowDown}");
    const lines = view.frame().split("\n");
    const names = lines.findIndex((line) => /S\s+M\s+T\s+W\s+T\s+F\s+S/u.test(line));
    expect(names).toBeGreaterThan(0);
    // The field above names the 30th too.
    expect(lines.slice(names + 1).join("\n")).toMatch(/\b30\s+31\b/u);
    expect(view.focused()?.name).toContain("August 30");
  });
});
