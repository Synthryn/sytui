import { createElement as h, type ReactElement } from "react";
import { CalendarDate, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import {
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  type CalendarCellRenderProps,
} from "../../src/components/calendar/index.ts";
import { Heading } from "../../src/components/heading/heading.ts";
import {
  RangeCalendar,
  type RangeCalendarProps,
} from "../../src/components/range-calendar/index.ts";
import doc from "../../../../showcase/src/docs/range-calendar/range-calendar.doc.tsx";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const june = (day: number): CalendarDate => new CalendarDate(2026, 6, day);
const range = (start: number, end: number) => ({ start: june(start), end: june(end) });

/** The focused cell shows in brackets: `isFocused` is the host's focus, so this reads real focus. */
const marked = ({ isFocused, formattedDate }: CalendarCellRenderProps): string =>
  isFocused ? `[${formattedDate}]` : formattedDate;

const calendar = (props: Partial<RangeCalendarProps<DateValue>> = {}): ReactElement =>
  h(
    RangeCalendar<DateValue>,
    { "aria-label": "Stay", defaultValue: range(8, 12), defaultFocusedValue: june(10), ...props },
    h(
      "view",
      { className: "flex gap-4" },
      h(Button, { slot: "previous" }, "<"),
      h(Heading),
      h(Button, { slot: "next" }, ">"),
    ),
    h(
      CalendarGrid,
      null,
      h(CalendarGridHeader, { children: (name: string) => h(CalendarHeaderCell, null, name) }),
      h(CalendarGridBody, {
        children: (date: CalendarDate) => h(CalendarCell, { date, children: marked }),
      }),
    ),
  );

const open = (props: Partial<RangeCalendarProps<DateValue>> = {}): Promise<Mounted> =>
  mount(calendar(props), { columns: 40, rows: 26 });

/** The names of the gridcells the accessibility tree publishes as selected. */
const selectedNames = (view: Mounted): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === "gridcell" && node.state.selected)
    .map((node) => node.name);

/** The days of the selected cells: "Monday, June 8, 2026" -> 8. */
const selectedDays = (view: Mounted): number[] =>
  selectedNames(view).map((name) => Number(/(\d+), 2026$/u.exec(name)?.[1]));

const day = (view: Mounted, text: string) => view.getByText(text);

function focusedDay(view: Mounted): string | null {
  return /\[(\d+)\]/u.exec(view.frame())?.[1] ?? null;
}

/** Two Tabs pass the previous and next buttons and land on the focused date. */
const intoGrid = (view: Mounted): Promise<void> => view.user.keyboard("{Tab}{Tab}");

const days = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

const inLocale = (locale: string): ReactElement => h(I18nProvider, { locale }, calendar());

describe("RangeCalendar", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/range-calendar/range-calendar.doc.tsx",
      import.meta.url,
    ).pathname,
    element: calendar(),
    text: "June 2026",
    token: "foreground",
  });

  it("is a named group whose grid publishes every date of the range as selected", async () => {
    const view = await open();
    view.getByRole("group", { name: "Stay" });
    view.getByRole("heading", { name: "June 2026" });
    view.getByRole("grid", { name: "Stay, June 2026" });
    expect(selectedDays(view)).toEqual(days(8, 12));
    expect(selectedNames(view)[0]).toBe("Monday, June 8, 2026");
  });

  it("selects a range with two presses and reports it as the same date type", async () => {
    const changes: unknown[] = [];
    const view = await open({ defaultValue: null, onChange: (value) => changes.push(value) });
    await view.user.press(day(view, "15"));
    expect(changes).toEqual([]);
    await view.user.press(day(view, "18"));
    expect(changes).toEqual([range(15, 18)]);
    expect(selectedDays(view)).toEqual(days(15, 18));
  });

  it("orders the ends when the second press is before the first", async () => {
    const changes: unknown[] = [];
    const view = await open({ defaultValue: null, onChange: (value) => changes.push(value) });
    await view.user.press(day(view, "18"));
    await view.user.press(day(view, "15"));
    expect(changes).toEqual([range(15, 18)]);
  });

  it("shows the span between the anchor and the hovered date before it is chosen", async () => {
    const view = await open({ defaultValue: null });
    await view.user.press(day(view, "15"));
    await view.user.hover(day(view, "19"));
    expect(selectedDays(view)).toEqual(days(15, 19));
  });

  it("anchors with Enter, follows the arrow keys and ends with Enter", async () => {
    const changes: unknown[] = [];
    const view = await open({
      defaultValue: null,
      onChange: (value) => changes.push(value),
    });
    await intoGrid(view);
    await view.user.keyboard("{Enter}{ArrowRight}{ArrowRight}");
    expect(focusedDay(view)).toBe("12");
    expect(selectedDays(view)).toEqual(days(10, 12));
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([range(10, 12)]);
  });

  it("drops the anchor with Escape and keeps the range", async () => {
    const changes: unknown[] = [];
    const view = await open({ onChange: (value) => changes.push(value) });
    await intoGrid(view);
    await view.user.keyboard("{Enter}{ArrowRight}{Escape}");
    expect(changes).toEqual([]);
    expect(selectedDays(view)).toEqual(days(8, 12));
  });

  it("starts a new range from the next press once one is chosen", async () => {
    const changes: unknown[] = [];
    const view = await open({ onChange: (value) => changes.push(value) });
    await view.user.press(day(view, "20"));
    await view.user.press(day(view, "22"));
    expect(changes).toEqual([range(20, 22)]);
    expect(selectedDays(view)).toEqual(days(20, 22));
  });

  it("flags the ends of the range as render props", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        RangeCalendar<DateValue>,
        { "aria-label": "Stay", defaultValue: range(8, 12) },
        h(
          CalendarGrid,
          null,
          h(CalendarGridBody, {
            children: (date: CalendarDate) =>
              h(CalendarCell, {
                date,
                children: ({ isSelectionStart, isSelectionEnd, formattedDate }) => {
                  seen.push(
                    `${String(isSelectionStart)}/${String(isSelectionEnd)} ${formattedDate}`,
                  );
                  return formattedDate;
                },
              }),
          }),
        ),
      ),
      { columns: 40, rows: 26 },
    );
    expect(seen).toContain("true/false 8");
    expect(seen).toContain("false/true 12");
    expect(new Set(seen.filter((entry) => entry.startsWith("true/")))).toEqual(
      new Set(["true/false 8"]),
    );
    await view.unmount();
  });

  it("refuses a range that crosses an unavailable date", async () => {
    const changes: unknown[] = [];
    const view = await open({
      defaultValue: null,
      isDateUnavailable: (date) => date.day === 17,
      onChange: (value) => changes.push(value),
    });
    await view.user.press(day(view, "15"));
    await view.user.press(day(view, "19"));
    expect(changes).toEqual([]);
  });

  it("accepts a range across an unavailable date with allowsNonContiguousRanges", async () => {
    const changes: unknown[] = [];
    const view = await open({
      defaultValue: null,
      allowsNonContiguousRanges: true,
      isDateUnavailable: (date) => date.day === 17,
      onChange: (value) => changes.push(value),
    });
    await view.user.press(day(view, "15"));
    await view.user.press(day(view, "19"));
    expect(changes).toEqual([range(15, 19)]);
  });

  it("refuses dates outside minValue and maxValue", async () => {
    const changes: unknown[] = [];
    const view = await open({
      defaultValue: null,
      minValue: june(10),
      maxValue: june(20),
      onChange: (value) => changes.push(value),
    });
    await view.user.press(day(view, "6"));
    await view.user.press(day(view, "25"));
    expect(changes).toEqual([]);
    await view.user.press(day(view, "12"));
    await view.user.press(day(view, "14"));
    expect(changes).toEqual([range(12, 14)]);
  });

  it("is invalid when its end is unavailable, and says so on the cells of the range", async () => {
    const view = await open({
      defaultValue: range(8, 12),
      isDateUnavailable: (date) => date.day === 12,
    });
    expect(view.getByRole("group", { name: "Stay", invalid: false })).toMatchObject({
      role: "group",
      name: "Stay",
    });
    expect(
      view.getByRole("gridcell", { name: "Monday, June 8, 2026", invalid: true }),
    ).toMatchObject({ role: "gridcell", name: "Monday, June 8, 2026" });
  });

  it("ignores every key and press while disabled", async () => {
    const changes: unknown[] = [];
    const view = await open({ isDisabled: true, onChange: (value) => changes.push(value) });
    await view.user.press(day(view, "20"));
    await view.user.press(day(view, "22"));
    await view.user.keyboard("{Tab}{Tab}{Tab}");
    expect(focusedDay(view)).toBeNull();
    expect(changes).toEqual([]);
  });

  it("shows but does not change the range while read only", async () => {
    const changes: unknown[] = [];
    const view = await open({ isReadOnly: true, onChange: (value) => changes.push(value) });
    await view.user.press(day(view, "20"));
    await view.user.press(day(view, "22"));
    expect(changes).toEqual([]);
    expect(selectedDays(view)).toEqual(days(8, 12));
  });

  it("is controlled by value", async () => {
    const view = await open({ value: range(3, 5) });
    await view.user.press(day(view, "15"));
    await view.user.press(day(view, "17"));
    expect(selectedDays(view)).toEqual(days(3, 5));
  });

  it("pages months with the buttons and PageDown", async () => {
    const view = await open();
    await view.user.press(view.getByText(">"));
    expect(view.getByRole("heading", { name: "July 2026" })).toMatchObject({
      role: "heading",
      name: "July 2026",
    });
    await view.user.press(view.getByText("<"));
    await intoGrid(view);
    await view.user.keyboard("{PageDown}");
    expect(view.getByRole("heading", { name: "July 2026" })).toMatchObject({
      role: "heading",
      name: "July 2026",
    });
  });

  describe("locales", () => {
    it("de-DE: German heading, date names and button names", async () => {
      const view = await mount(inLocale("de-DE"), { columns: 40, rows: 26 });
      view.getByRole("heading", { name: "Juni 2026" });
      view.getByRole("button", { name: "Zurück" });
      view.getByRole("button", { name: "Weiter" });
      expect(selectedNames(view)[0]).toBe("Montag, 8. Juni 2026");
    });

    it("ja-JP: Japanese heading, date names and button names", async () => {
      const view = await mount(inLocale("ja-JP"), { columns: 40, rows: 26 });
      view.getByRole("heading", { name: "2026年6月" });
      view.getByRole("button", { name: "前へ" });
      expect(selectedNames(view)[0]).toBe("2026年6月8日月曜日");
    });

    it("he-IL (right to left): ArrowLeft extends the range to the next day", async () => {
      const view = await mount(inLocale("he-IL"), { columns: 40, rows: 26 });
      view.getByRole("button", { name: "הבא" });
      await intoGrid(view);
      expect(focusedDay(view)).toBe("10");
      await view.user.keyboard("{Enter}{ArrowLeft}");
      expect(focusedDay(view)).toBe("11");
      expect(selectedNames(view)).toHaveLength(2);
    });
  });
});
