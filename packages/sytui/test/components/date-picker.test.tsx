import { createElement as h, type ReactElement } from "react";
import { CalendarDate, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Calendar } from "../../src/components/calendar/index.ts";
import { Dialog } from "../../src/components/dialog/dialog.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form } from "../../src/components/form/form.ts";
import { Label } from "../../src/components/label/label.ts";
import { Group } from "../../src/components/group/group.ts";
import { Popover } from "../../src/components/popover/popover.ts";
import { Text } from "../../src/components/text/text.ts";
import { DatePicker, type DatePickerProps } from "../../src/components/date-picker/index.ts";
import { calendarParts, firstLine, focusedDay, inLocale, input } from "./picker-support.ts";
import doc from "../../src/components/date-picker/date-picker.doc.ts";
import { checkDoc } from "./check-doc.ts";
import { mount, unmountAll } from "./support.ts";

const picker = (props: Partial<DatePickerProps<DateValue>> = {}): ReactElement =>
  h(
    DatePicker<DateValue>,
    { "aria-label": "Date", ...props },
    h(Group, { className: "flex" }, input(), h(Button, null, "v")),
    h(Text, { slot: "description" }, "Pick one"),
    h(FieldError),
    h(Popover, null, h(Dialog, null, h(Calendar, null, ...calendarParts()))),
  );

const june10 = new CalendarDate(2026, 6, 10);
const SIZE = { columns: 50, rows: 20 };

describe("DatePicker", () => {
  afterEach(unmountAll);

  it("matches its doc module", async () => {
    const checked = await checkDoc(
      doc,
      new URL("../../src/components/date-picker/date-picker.doc.ts", import.meta.url).pathname,
    );
    expect(checked.size).toBeGreaterThan(0);
  });

  it("opens on Alt+ArrowDown, focuses the date, and Escape restores focus to the segment", async () => {
    const view = await mount(picker({ defaultValue: june10 }), SIZE);
    expect(firstLine(view)).toBe("[6]/10/2026");
    await view.user.keyboard("{Alt+ArrowDown}");
    expect(view.getByRole("dialog")).toBeDefined();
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
    let data: Record<string, string> = {};
    const view = await mount(
      h(
        Form,
        { onSubmit: (event) => (data = { ...event.data }) },
        picker({ name: "day", defaultValue: june10 }),
        h(Button, { type: "submit" }, "Go"),
      ),
      SIZE,
    );
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Enter}");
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
    expect(view.getByRole("button", { name: "Calendar Date" })).toBeDefined();
    await view.user.keyboard("{Alt+ArrowDown}");
    expect(view.getByRole("dialog", { name: "Calendar Date" })).toBeDefined();
  });

  it("orders segments by locale", async () => {
    const view = await mount(inLocale("de-DE", picker({ defaultValue: june10 })), SIZE);
    expect(firstLine(view)).toBe("[10].6.2026");
  });
});
