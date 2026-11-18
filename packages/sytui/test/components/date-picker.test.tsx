import { createElement as h, type ReactElement } from "react";
import { CalendarDate, CalendarDateTime, type DateValue } from "@internationalized/date";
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
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { instanceOfHandle, type DirectHandle } from "../../src/react/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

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

  it(
    "matches its doc module",
    async () => {
      const checked = await checkDoc(
        doc,
        new URL("../../../../showcase/src/docs/date-picker/date-picker.doc.tsx", import.meta.url)
          .pathname,
      );
      expect(checked.size).toBeGreaterThan(0);
    },
    DOC_TIMEOUT,
  );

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

const focusedRole = (): unknown => {
  const handle: DirectHandle | null = getFocused();
  return handle === null ? null : instanceOfHandle(handle)?.props.role;
};
const text = (view: Mounted): string => view.frame();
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
      expect(view.getByRole("dialog")).toBeDefined();
      await pressText(view, "15");
      expect(seen).toEqual(["2026-06-15"]);
      expect(view.queryByRole("dialog")).toBeNull();
      expect(firstLine(view)).toContain("6/15/2026");
    });

    it("Escape after a pointer open returns focus to the button", async () => {
      const view = await mount(picker({ defaultValue: june10 }), SIZE);
      await view.user.keyboard("{Tab}{Tab}{Tab}");
      await view.user.press(view.getByRole("button", { name: "Calendar Date" }));
      expect(view.getByRole("dialog")).toBeDefined();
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
      expect(view.getByRole("dialog")).toBeDefined();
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
      expect(view.getByRole("dialog")).toBeDefined();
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
      await view.user.keyboard("{Tab}{Tab}{Tab}");
      expect(firstLine(view)).toBe("6/10/2026");
      await pressText(view, "Birthday");
      expect(firstLine(view)).toBe("[6]/10/2026");
    });
  });

  describe("RTL", () => {
    it("he-IL: segments run right to left and the dialog is named in Hebrew", async () => {
      const view = await mount(inLocale("he-IL", picker({ defaultValue: june10 })), SIZE);
      expect(firstLine(view)).toContain("2026.6.");
      expect(view.getByRole("button", { name: "לוח שנה Date" })).toBeDefined();
      await view.user.keyboard("{Alt+ArrowDown}");
      expect(view.getByRole("dialog", { name: "לוח שנה Date" })).toBeDefined();
      expect(focusedDay(view)).toBe("10");
      await view.user.keyboard("{ArrowLeft}{Enter}");
      expect(firstLine(view)).toBe("2026.6.[11]");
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
      expect(text(view)).toContain("Value must be 6/10/2026 or earlier.");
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
      expect(text(view)).toContain("Value must be 6/10/2026 or later.");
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
      expect(text(view)).toContain("Selected date unavailable.");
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
      expect(text(view)).toContain("Not on a Wednesday");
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
      expect(text(view)).not.toContain("Value must be");
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Enter}");
      expect(submitted).toEqual([]);
      expect(text(view)).toContain("Value must be 6/10/2026 or earlier.");
      expect(firstLine(view)).toContain("[6]");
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
      expect(text(view)).toContain("Taken");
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
      await view.user.keyboard("{Tab}{Tab}{Tab}");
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
      expect(view.getByRole("dialog")).toBeDefined();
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
      expect(view.getByRole("dialog")).toBeDefined();
      expect(firstLine(view)).toContain("6/11/2026");
    });
  });
});
