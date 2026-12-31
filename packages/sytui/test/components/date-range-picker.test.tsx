import { createElement as h, type ReactElement } from "react";
import { CalendarDate, CalendarDateTime, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Dialog } from "../../src/components/dialog/dialog.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form, type FormSubmitEvent } from "../../src/components/form/form.ts";
import { Label } from "../../src/components/label/label.ts";
import { Group } from "../../src/components/group/group.ts";
import { Popover } from "../../src/components/popover/popover.ts";
import { RangeCalendar } from "../../src/components/range-calendar/index.ts";
import {
  DateRangePicker,
  type DateRangePickerProps,
} from "../../src/components/date-range-picker/index.ts";
import {
  calendarParts,
  firstLine,
  focusedDay,
  inLocale,
  input,
  nodesOf,
  pressText,
} from "./picker-support.ts";
import doc from "../../../../showcase/src/docs/date-range-picker/date-range-picker.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const picker = (props: Partial<DateRangePickerProps<DateValue>> = {}): ReactElement =>
  h(
    DateRangePicker<DateValue>,
    { "aria-label": "Stay", ...props },
    h(
      Group,
      { className: "flex" },
      input("start"),
      h("text", null, " - "),
      input("end"),
      h(Button, null, "v"),
    ),
    h(FieldError),
    h(Popover, null, h(Dialog, null, h(RangeCalendar, null, ...calendarParts()))),
  );

const june = (day: number): CalendarDate => new CalendarDate(2026, 6, day);
const SIZE = { columns: 60, rows: 30 };

describe("DateRangePicker", () => {
  afterEach(unmountAll);

  it("matches its doc module", async () => {
    const checked = await checkDoc(
      doc,
      new URL(
        "../../../../showcase/src/docs/date-range-picker/date-range-picker.doc.tsx",
        import.meta.url,
      ).pathname,
    );
    expect(checked.size).toBeGreaterThan(0);
  });

  it("opens on Alt+ArrowDown and commits the second date chosen", async () => {
    const seen: string[] = [];
    const view = await mount(
      picker({
        defaultValue: { start: june(10), end: june(12) },
        onChange: (value) => seen.push(`${String(value?.start)}..${String(value?.end)}`),
      }),
      SIZE,
    );
    expect(firstLine(view)).toMatch(/^\[6\]\/10\/2026\s+(-\s+)?6\/12\/2026$/u);
    await view.user.keyboard("{Alt+ArrowDown}");
    expect(focusedDay(view)).toBe("10");
    await view.user.keyboard("{Enter}{ArrowRight}{ArrowRight}{Enter}");
    expect(seen).toEqual(["2026-06-10..2026-06-12"]);
    expect(view.queryByRole("dialog")).toBeNull();
  });

  it("submits the start and end under their names", async () => {
    let data: FormSubmitEvent["data"] = {};
    const view = await mount(
      h(
        Form,
        { onSubmit: (event) => (data = { ...event.data }) },
        picker({
          startName: "from",
          endName: "to",
          defaultValue: { start: june(10), end: june(12) },
        }),
        h(Button, { type: "submit" }, "Go"),
      ),
      SIZE,
    );
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Enter}");
    expect(data).toEqual({ from: "2026-06-10", to: "2026-06-12" });
  });
});

const range = (a: number, b: number): { start: CalendarDate; end: CalendarDate } => ({
  start: june(a),
  end: june(b),
});
const WIDE = { columns: 70, rows: 20 };
const spinbuttons = (view: Mounted): string[] => nodesOf(view, "spinbutton").map((n) => n.name);
const show = (r: { start: DateValue; end: DateValue } | null): string =>
  `${String(r?.start)}..${String(r?.end)}`;

const pick = async (allows: boolean): Promise<string[]> => {
  const seen: string[] = [];
  const view = await mount(
    picker({
      defaultValue: range(10, 11),
      isDateUnavailable: (date) => date.day === 12,
      allowsNonContiguousRanges: allows,
      onChange: (value) => seen.push(show(value)),
    }),
    WIDE,
  );
  await view.user.keyboard("{Alt+ArrowDown}");
  await view.user.keyboard("{Enter}{ArrowRight}{ArrowRight}{ArrowRight}{Enter}");
  await unmountAll();
  return seen;
};

describe("DateRangePicker behaviour", () => {
  afterEach(unmountAll);

  describe("pointer", () => {
    it("chooses start and end by pressing two days, and commits on the second", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({ defaultValue: range(10, 12), onChange: (value) => seen.push(show(value)) }),
        SIZE,
      );
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}");
      await view.user.keyboard("{Alt+ArrowDown}");
      await pressText(view, "16");
      expect(seen).toEqual([]);
      view.getByRole("dialog");
      await pressText(view, "19");
      expect(seen).toEqual(["2026-06-16..2026-06-19"]);
      expect(view.queryByRole("dialog")).toBeNull();
      expect(firstLine(view)).toMatch(/\[?6\]?\/16\/2026\s+(-\s+)?6\/19\/2026/u);
    });

    it("pressing the later day first still commits an ordered range", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({ defaultValue: range(10, 12), onChange: (value) => seen.push(show(value)) }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await pressText(view, "24");
      await pressText(view, "17");
      expect(seen).toEqual(["2026-06-17..2026-06-24"]);
    });

    it("does not choose an unavailable day", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({
          defaultValue: range(10, 12),
          isDateUnavailable: (date) => date.day === 15,
          onChange: (value) => seen.push(show(value)),
        }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await pressText(view, "15");
      await pressText(view, "16");
      expect(seen).toEqual([]);
    });
  });

  describe("segments", () => {
    it("names the start and end inputs and walks start then end with Tab", async () => {
      const view = await mount(picker({ defaultValue: range(10, 12) }), WIDE);
      const names = nodesOf(view, "group").map((node) => node.name);
      expect(names).toContain("Start Date");
      expect(names).toContain("End Date");
      await view.user.keyboard("{Tab}{Tab}{Tab}");
      expect(firstLine(view)).toMatch(/^6\/10\/\[2026\]\s+(-\s+)?6\/12\/2026$/u);
      await view.user.keyboard("{Tab}");
      expect(firstLine(view)).toMatch(/^6\/10\/2026\s+(-\s+)?\[6\]\/12\/2026$/u);
    });

    it("typing past the start's year moves on to the end's month", async () => {
      const view = await mount(picker(), WIDE);
      await view.user.keyboard("6");
      await view.user.keyboard("1");
      await view.user.keyboard("0");
      await view.user.keyboard("2");
      await view.user.keyboard("0");
      await view.user.keyboard("2");
      await view.user.keyboard("6");
      expect(firstLine(view)).toMatch(/6\/10\/2026.*\[mm\]\/dd\/yyyy/u);
    });

    it("commits when both ends are typed", async () => {
      const seen: string[] = [];
      const view = await mount(picker({ onChange: (value) => seen.push(show(value)) }), WIDE);
      for (const key of "61020266122026") await view.user.keyboard(key);
      expect(seen.at(-1)).toBe("2026-06-10..2026-06-12");
    });

    it("an end before the start is invalid and says so", async () => {
      const view = await mount(
        picker({ defaultValue: range(12, 10), validationBehavior: "aria" }),
        WIDE,
      );
      expect(view.frame()).toContain("Start date must be before end date.");
      const invalid = nodesOf(view, "spinbutton").filter((node) => node.state.invalid === true);
      expect(invalid.length).toBe(spinbuttons(view).length);
    });
  });

  describe("validation", () => {
    it("a range past maxValue is invalid with aria behaviour", async () => {
      const view = await mount(
        picker({ defaultValue: range(10, 25), maxValue: june(20), validationBehavior: "aria" }),
        WIDE,
      );
      expect(view.frame()).toContain("Value must be 6/20/2026 or earlier.");
    });

    it("a range before minValue is invalid", async () => {
      const view = await mount(
        picker({ defaultValue: range(2, 12), minValue: june(5), validationBehavior: "aria" }),
        WIDE,
      );
      expect(view.frame()).toContain("Value must be 6/5/2026 or later.");
    });

    it("a range ending on an unavailable date is invalid", async () => {
      const view = await mount(
        picker({
          defaultValue: range(10, 20),
          isDateUnavailable: (date) => date.day === 20,
          validationBehavior: "aria",
        }),
        WIDE,
      );
      expect(view.frame()).toContain("Selected date unavailable.");
    });

    // React Aria validates only the two ends; the calendar is what keeps a pick contiguous.
    it("a range crossing an unavailable date is valid, as in React Aria", async () => {
      const view = await mount(
        picker({
          defaultValue: range(10, 14),
          isDateUnavailable: (date) => date.day === 12,
          validationBehavior: "aria",
        }),
        WIDE,
      );
      expect(view.frame()).not.toContain("Selected date unavailable.");
      expect(nodesOf(view, "spinbutton").some((node) => node.state.invalid === true)).toBe(false);
    });

    it("the calendar stops a pick before the unavailable date unless non-contiguous is allowed", async () => {
      expect(await pick(false)).toEqual(["2026-06-10..2026-06-11"]);
      expect(await pick(true)).toEqual(["2026-06-10..2026-06-13"]);
    });

    it("uses the custom validate", async () => {
      const view = await mount(
        picker({
          defaultValue: range(10, 12),
          validate: () => "Too short",
          validationBehavior: "aria",
        }),
        WIDE,
      );
      expect(view.frame()).toContain("Too short");
    });

    it("shows the server's errors under the start name", async () => {
      const view = await mount(
        h(
          Form,
          { validationErrors: { from: "Booked" } },
          picker({ startName: "from", endName: "to", defaultValue: range(10, 12) }),
        ),
        WIDE,
      );
      expect(view.frame()).toContain("Booked");
    });

    it("keeps a server error through submits that edited nothing", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        h(
          Form,
          { validationErrors: { from: "Booked" }, onSubmit: (event) => submitted.push(event.data) },
          picker({ startName: "from", endName: "to", defaultValue: range(10, 12) }),
          h(Button, { type: "submit" }, "Go"),
        ),
        WIDE,
      );
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Enter}");
      await view.user.press(view.getByRole("button", { name: "Go" }));
      expect(submitted).toEqual([]);
      expect(view.frame()).toContain("Booked");
    });

    it("native: blocks the submit of an invalid range", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        h(
          Form,
          { onSubmit: (event) => submitted.push(event.data) },
          picker({
            startName: "from",
            endName: "to",
            defaultValue: range(10, 25),
            maxValue: june(20),
          }),
          h(Button, { type: "submit" }, "Go"),
        ),
        WIDE,
      );
      expect(view.frame()).not.toContain("Value must be");
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Enter}");
      expect(submitted).toEqual([]);
      expect(view.frame()).toContain("Value must be 6/20/2026 or earlier.");
    });
  });

  describe("time", () => {
    const from = new CalendarDateTime(2026, 6, 10, 9, 30);
    const to = new CalendarDateTime(2026, 6, 12, 17, 45);

    it("minute granularity gives each input its time segments", async () => {
      const view = await mount(
        picker({ defaultValue: { start: from, end: to }, granularity: "minute", hourCycle: 24 }),
        { columns: 90, rows: 20 },
      );
      expect(spinbuttons(view)).toEqual([
        "Month",
        "Day",
        "Year",
        "Hour",
        "Minute",
        "Month",
        "Day",
        "Year",
        "Hour",
        "Minute",
      ]);
      expect(firstLine(view)).toContain("17:45");
    });

    it("a chosen range keeps the times of the value", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({
          defaultValue: { start: from, end: to },
          granularity: "minute",
          hourCycle: 24,
          onChange: (value) => seen.push(show(value)),
        }),
        { columns: 90, rows: 20 },
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await pressText(view, "16");
      await pressText(view, "18");
      expect(seen.at(-1)).toBe("2026-06-16T09:30:00..2026-06-18T17:45:00");
    });
  });

  describe("disabled and read-only", () => {
    it("disabled: Alt+ArrowDown does not open and the button is disabled", async () => {
      const view = await mount(picker({ defaultValue: range(10, 12), isDisabled: true }), SIZE);
      await view.user.keyboard("{Alt+ArrowDown}");
      expect(view.queryByRole("dialog")).toBeNull();
      expect(nodesOf(view, "button").some((node) => node.state.disabled)).toBe(true);
    });

    it("read-only: nothing opens and the value stays", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({
          defaultValue: range(10, 12),
          isReadOnly: true,
          onChange: (value) => seen.push(show(value)),
        }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await view.user.keyboard("{ArrowUp}");
      expect(view.queryByRole("dialog")).toBeNull();
      expect(seen).toEqual([]);
    });
  });

  describe("controlled", () => {
    it("isOpen with onOpenChange: the picker asks and the parent decides", async () => {
      const asked: boolean[] = [];
      const view = await mount(
        picker({
          defaultValue: range(10, 12),
          isOpen: false,
          onOpenChange: (open) => asked.push(open),
        }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      expect(asked).toEqual([true]);
      expect(view.queryByRole("dialog")).toBeNull();
    });

    it("isOpen true shows the popover and Escape asks to close", async () => {
      const asked: boolean[] = [];
      const view = await mount(
        picker({
          defaultValue: range(10, 12),
          isOpen: true,
          onOpenChange: (open) => asked.push(open),
        }),
        SIZE,
      );
      view.getByRole("dialog");
      await view.user.keyboard("{Escape}");
      expect(asked).toEqual([false]);
    });

    it("a controlled value changes only through onChange and follows a new prop", async () => {
      const seen: string[] = [];
      const view = await mount(
        picker({ value: range(10, 12), onChange: (value) => seen.push(show(value)) }),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      await pressText(view, "16");
      await pressText(view, "18");
      expect(seen).toEqual(["2026-06-16..2026-06-18"]);
      expect(firstLine(view)).toMatch(/\[?6\]?\/10\/2026\s+(-\s+)?6\/12\/2026/u);
      await view.rerender(picker({ value: range(3, 5) }));
      expect(firstLine(view)).toMatch(/\[?6\]?\/3\/2026\s+(-\s+)?6\/5\/2026/u);
    });
  });

  describe("focus and RTL", () => {
    it("Escape restores focus to the segment that opened it", async () => {
      const view = await mount(picker({ defaultValue: range(10, 12) }), SIZE);
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
      expect(firstLine(view)).toMatch(/\s+(-\s+)?\[6\]\/12\/2026$/u);
      await view.user.keyboard("{Alt+ArrowDown}");
      view.getByRole("dialog");
      await view.user.keyboard("{Escape}");
      expect(view.queryByRole("dialog")).toBeNull();
      expect(firstLine(view)).toMatch(/\s+(-\s+)?\[6\]\/12\/2026$/u);
    });

    it("presses the Label to focus the start's first segment", async () => {
      const view = await mount(
        h(
          DateRangePicker<DateValue>,
          { defaultValue: range(10, 12) },
          h(Label, null, "Stay"),
          h(
            Group,
            { className: "flex" },
            input("start"),
            h("text", null, " - "),
            input("end"),
            h(Button, null, "v"),
          ),
          h(Popover, null, h(Dialog, null, h(RangeCalendar, null, ...calendarParts()))),
        ),
        SIZE,
      );
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}");
      await pressText(view, "Stay");
      expect(firstLine(view)).toMatch(/^\[6\]\/10\/2026/u);
    });

    it("he-IL: the dialog is named in Hebrew and the range commits", async () => {
      const seen: string[] = [];
      const view = await mount(
        inLocale(
          "he-IL",
          picker({ defaultValue: range(10, 12), onChange: (value) => seen.push(show(value)) }),
        ),
        SIZE,
      );
      await view.user.keyboard("{Alt+ArrowDown}");
      view.getByRole("dialog", { name: "לוח שנה Stay" });
      await view.user.keyboard("{Enter}");
      await view.user.keyboard("{ArrowLeft}{ArrowLeft}{Enter}");
      expect(seen).toEqual(["2026-06-10..2026-06-12"]);
    });
  });
});

describe("a disabled DateRangePicker in a Form", () => {
  afterEach(unmountAll);

  it("submits neither end of its range", async () => {
    const sent: FormSubmitEvent["data"][] = [];
    const view = await mount(
      h(
        Form,
        { onSubmit: (event: FormSubmitEvent) => sent.push(event.data) },
        h(DateRangePicker<DateValue>, {
          "aria-label": "Stay",
          startName: "from",
          endName: "to",
          isDisabled: true,
          defaultValue: {
            start: new CalendarDate(2026, 6, 10),
            end: new CalendarDate(2026, 6, 13),
          },
        }),
        h(Button, { type: "submit" }, "Send"),
      ),
      { columns: 60, rows: 8 },
    );
    await view.user.press(view.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([{}]);
  });
});
