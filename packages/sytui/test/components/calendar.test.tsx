import { createElement as h, type ReactElement } from "react";
import {
  getLocalTimeZone,
  today,
  CalendarDate,
  CalendarDateTime,
  getDayOfWeek,
  type DateValue,
} from "@internationalized/date";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  type CalendarCellProps,
  type CalendarCellRenderProps,
  type CalendarGridProps,
  type CalendarProps,
} from "../../src/components/calendar/index.ts";
import { RangeCalendar } from "../../src/components/range-calendar/index.ts";
import { Button } from "../../src/components/button/button.ts";
import { Heading } from "../../src/components/heading/heading.ts";
import { Text } from "../../src/components/text/text.ts";
import doc from "../../../../showcase/src/docs/calendar/calendar.doc.tsx";
import { find, must } from "./centering-support.ts";
import { boxes } from "./layout-support.ts";
import { inLocale } from "./picker-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** The focused cell shows in brackets: `isFocused` is the host's focus, so this reads real focus. */
const marked: CalendarCellProps["children"] = ({ isFocused, formattedDate }) =>
  isFocused ? `[${formattedDate}]` : formattedDate;

const selectedNames = (view: Mounted): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === "gridcell" && node.state.selected)
    .map((node) => node.name);

/** A `className` that records the render props of one cell (June 10) and marks the selection. */
const recordJune10 =
  (seen: Record<string, boolean | string>[]) =>
  (values: CalendarCellRenderProps): string => {
    if (values.date.day === 10 && values.date.month === 6)
      seen.push({
        selected: values.isSelected,
        outside: values.isOutsideMonth,
        formatted: values.formattedDate,
      });
    return values.isSelected ? "bg-primary" : "";
  };

const tally =
  (todays: number[], outside: string[]) =>
  ({ isToday, isOutsideMonth, formattedDate }: CalendarCellRenderProps): string => {
    if (isToday) todays.push(1);
    if (isOutsideMonth) outside.push(formattedDate);
    return formattedDate;
  };

const recordHover =
  (hovered: string[]) =>
  (values: CalendarCellRenderProps): string => {
    if (values.isHovered) hovered.push(values.date.toString());
    return "flex justify-center w-8";
  };

const grid = (
  props: Omit<CalendarGridProps, "children"> = {},
  cell: Partial<CalendarCellProps> = {},
): ReactElement =>
  h(
    CalendarGrid,
    props,
    h(CalendarGridHeader, { children: (day: string) => h(CalendarHeaderCell, null, day) }),
    h(CalendarGridBody, {
      children: (date: CalendarDate) => h(CalendarCell, { date, children: marked, ...cell }),
    }),
  );

const header = (): ReactElement =>
  h(
    "view",
    { className: "flex gap-4" },
    h(Button, { slot: "previous" }, "<"),
    h(Heading),
    h(Button, { slot: "next" }, ">"),
  );

const calendar = (
  props: Partial<CalendarProps<DateValue>> = {},
  grids: ReactElement = grid(),
): ReactElement =>
  h(
    Calendar<DateValue>,
    { "aria-label": "Date", defaultValue: new CalendarDate(2026, 6, 10), ...props },
    header(),
    grids,
  );

function focusedDay(view: Mounted): string | null {
  return /\[(\d+)\]/u.exec(view.frame())?.[1] ?? null;
}

const day = (view: Mounted, text: string) => view.getByText(text);

async function open(props: Partial<CalendarProps<DateValue>> = {}): Promise<Mounted> {
  return mount(calendar(props), { columns: 40, rows: 26 });
}

/** The first control takes focus on mount: two Tabs pass the next button and land on the focused date. */
async function intoGrid(view: Mounted): Promise<void> {
  await view.user.keyboard("{Tab}{Tab}{Tab}");
}

describe("Calendar", () => {
  afterEach(() => {
    vi.useRealTimers();
    return unmountAll();
  });

  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/calendar/calendar.doc.tsx", import.meta.url)
      .pathname,
    element: calendar(),
    text: "June 2026",
    token: "foreground",
  });

  it("is a named group with a heading, buttons and a grid of named gridcells", async () => {
    const view = await open();
    view.getByRole("group", { name: "Date" });
    view.getByRole("heading", { name: "June 2026" });
    view.getByRole("button", { name: "Previous" });
    view.getByRole("button", { name: "Next" });
    view.getByRole("grid", { name: "Date, June 2026" });
    view.getByRole("columnheader", { name: "Sunday" });
    const nodes = view.accessibility().nodes;
    expect(nodes.filter((node) => node.role === "row")).toHaveLength(6);
    expect(nodes.filter((node) => node.role === "gridcell")).toHaveLength(35);
    expect(selectedNames(view)).toEqual(["Wednesday, June 10, 2026"]);
    const group = nodes.find((node) => node.role === "group");
    const gridNode = nodes.find((node) => node.role === "grid");
    expect(gridNode?.parentId).toBe(group?.id);
    expect(nodes.find((node) => node.role === "gridcell")?.parentId).not.toBe(gridNode?.id);
  });

  it("lays the month out in seven columns of five cells with the weekday names above", async () => {
    const view = await open();
    const rows = view.frame().split("\n");
    const text = rows.filter((row) => row.trim() !== "");
    const weekdays = text.findIndex((row) => /^\s+S\s+M\s+T\s+W\s+T\s+F\s+S$/u.test(row));
    expect(weekdays).toBeGreaterThan(0);
    expect(text[weekdays + 1]).toMatch(/^\s+31\s+1\s+2\s+3\s+4\s+5\s+6$/u);
    expect(Math.max(...rows.map((row) => row.length))).toBeLessThanOrEqual(36);
  });

  it("draws each day as a five by three cell block with its number on the middle row", async () => {
    const view = await open();
    const cells = boxes("gridcell");
    expect(new Set(cells.map((cell) => cell.width))).toEqual(new Set([5]));
    expect(new Set(cells.map((cell) => cell.height))).toEqual(new Set([3]));
    const ten = must(cells[10], "June 10");
    const at = find(view, "10");
    expect(at.row).toBe(ten.row + 1);
  });

  it("puts each weekday name over the column of its days", async () => {
    await open();
    const heads = boxes("columnheader");
    const days = boxes("gridcell").slice(0, 7);
    expect(heads.map((head) => [head.column, head.width])).toEqual(
      days.map((cell) => [cell.column, cell.width]),
    );
    const pitch = days.slice(1).map((cell, index) => cell.column - must(days[index], "day").column);
    expect(new Set(pitch)).toEqual(new Set([5]));
  });

  it("selects the pressed date and reports it as the same date type", async () => {
    const changes: unknown[] = [];
    const view = await open({ onChange: (value) => changes.push(value) });
    await view.user.press(day(view, "15"));
    expect(changes).toEqual([new CalendarDate(2026, 6, 15)]);
    expect(selectedNames(view)).toEqual(["Monday, June 15, 2026"]);
  });

  it("keeps the type of a date-time value", async () => {
    const changes: unknown[] = [];
    const view = await mount(
      calendar({
        defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30),
        onChange: (value) => changes.push(value),
      }),
    );
    await view.user.press(day(view, "15"));
    expect(changes).toEqual([new CalendarDateTime(2026, 6, 15, 14, 30)]);
  });

  it("moves focus with the arrow keys, Home and End", async () => {
    const view = await open();
    await intoGrid(view);
    expect(focusedDay(view)).toBe("10");
    await view.user.keyboard("{ArrowRight}");
    expect(focusedDay(view)).toBe("11");
    await view.user.keyboard("{ArrowDown}");
    expect(focusedDay(view)).toBe("18");
    await view.user.keyboard("{ArrowLeft}");
    expect(focusedDay(view)).toBe("17");
    await view.user.keyboard("{ArrowUp}");
    expect(focusedDay(view)).toBe("10");
    await view.user.keyboard("{Home}");
    expect(focusedDay(view)).toBe("7");
    await view.user.keyboard("{End}");
    expect(focusedDay(view)).toBe("13");
  });

  it("pages months with PageUp/PageDown", async () => {
    const view = await open();
    await intoGrid(view);
    await view.user.keyboard("{PageDown}");
    view.getByRole("heading", { name: "July 2026" });
    expect(focusedDay(view)).toBe("10");
    await view.user.keyboard("{PageUp}");
    await view.user.keyboard("{PageUp}");
    view.getByRole("heading", { name: "May 2026" });
  });

  it("pages years with Shift+PageDown", async () => {
    const view = await open();
    await intoGrid(view);
    await view.user.keyboard("{Shift>}{PageDown}{/Shift}");
    view.getByRole("heading", { name: "June 2027" });
    expect(focusedDay(view)).toBe("10");
  });

  it("walks across a month edge by day", async () => {
    const view = await open({ defaultValue: new CalendarDate(2026, 6, 30) });
    await intoGrid(view);
    await view.user.keyboard("{ArrowRight}");
    view.getByRole("heading", { name: "July 2026" });
    expect(focusedDay(view)).toBe("1");
  });

  it("selects the focused date with Enter and Space", async () => {
    const changes: unknown[] = [];
    const view = await open({ onChange: (value) => changes.push(value) });
    await intoGrid(view);
    await view.user.keyboard("{ArrowRight}{Enter}");
    await view.user.keyboard("{ArrowRight} ");
    expect(changes).toEqual([new CalendarDate(2026, 6, 11), new CalendarDate(2026, 6, 12)]);
  });

  it("Tab visits the buttons then one cell, and leaves the grid in one step", async () => {
    const view = await mount(
      h("view", { className: "flex-col" }, calendar(), h(Button, { id: "after" }, "after")),
      { columns: 40, rows: 26 },
    );
    // The previous button holds the initial focus.
    expect(focusedDay(view)).toBeNull();
    await view.user.keyboard("{Tab}{Tab}");
    expect(focusedDay(view)).toBeNull();
    await view.user.keyboard("{Tab}");
    expect(focusedDay(view)).toBe("10");
    await view.user.keyboard("{Tab}");
    expect(focusedDay(view)).toBeNull();
    await view.user.keyboard("{Shift+Tab}");
    expect(focusedDay(view)).toBe("10");
  });

  it("pages with the buttons and leaves the focus on the button", async () => {
    const view = await open();
    await view.user.press(view.getByText(">"));
    view.getByRole("heading", { name: "July 2026" });
    view.getByRole("grid", { name: "Date, July 2026" });
    expect(focusedDay(view)).toBeNull();
    await view.user.press(view.getByText("<"));
    await view.user.press(view.getByText("<"));
    view.getByRole("heading", { name: "May 2026" });
  });

  it("disables a button when no date in that direction can be selected", async () => {
    const view = await open({
      minValue: new CalendarDate(2026, 6, 1),
      maxValue: new CalendarDate(2026, 6, 30),
    });
    expect(view.getByRole("button", { name: "Previous", disabled: true })).toMatchObject({
      role: "button",
      name: "Previous",
    });
    expect(view.getByRole("button", { name: "Next", disabled: true })).toMatchObject({
      role: "button",
      name: "Next",
    });
  });

  it("refuses dates outside minValue and maxValue", async () => {
    const changes: unknown[] = [];
    const view = await open({
      minValue: new CalendarDate(2026, 6, 9),
      maxValue: new CalendarDate(2026, 6, 20),
      onChange: (value) => changes.push(value),
    });
    view.getByRole("gridcell", { name: "Monday, June 8, 2026", disabled: true });
    view.getByRole("gridcell", { name: "Tuesday, June 9, 2026", disabled: false });
    await view.user.press(day(view, "8"));
    await view.user.press(day(view, "22"));
    expect(changes).toEqual([]);
    await intoGrid(view);
    await view.user.keyboard("{PageDown}");
    expect(focusedDay(view)).toBe("20");
  });

  it("keeps unavailable dates focusable but not selectable", async () => {
    const changes: unknown[] = [];
    const view = await open({
      isDateUnavailable: (date) => [0, 6].includes(getDayOfWeek(date, "en-US")),
      onChange: (value) => changes.push(value),
    });
    view.getByRole("gridcell", { name: "Saturday, June 13, 2026", disabled: true });
    await intoGrid(view);
    await view.user.keyboard("{ArrowDown}{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(focusedDay(view)).toBe("20");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([]);
    await view.user.keyboard("{ArrowLeft}{Enter}");
    expect(changes).toEqual([new CalendarDate(2026, 6, 19)]);
    await view.user.press(day(view, "13"));
    expect(changes).toHaveLength(1);
  });

  it("is invalid when the selection is unavailable, and says so on the selected cell", async () => {
    const view = await open({
      defaultValue: new CalendarDate(2026, 6, 13),
      isDateUnavailable: (date) => date.day === 13,
    });
    expect(view.getByRole("group", { name: "Date", invalid: false })).toMatchObject({
      role: "group",
      name: "Date",
    });
    expect(
      view.getByRole("gridcell", { name: "Saturday, June 13, 2026", invalid: true }),
    ).toMatchObject({ role: "gridcell", name: "Saturday, June 13, 2026" });
  });

  it("keeps the number of an invalid selection readable on its fill", async () => {
    // The date is unavailable too, and that state colours text like the invalid fill.
    const view = await mount(
      calendar({
        defaultValue: new CalendarDate(2026, 6, 13),
        isDateUnavailable: (date) => date.day === 13,
      }),
      { columns: 40, rows: 26, painted: true },
    );
    const cell = view.cell("13");

    expect(cell.background).not.toBeNull();
    expect(cell.foreground).not.toBe(cell.background);
  });

  it("shows today as selected once it is picked", async () => {
    // Mid-month, so its number is not also printed for a day of the month before or after.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 15, 12) });
    onTestFinished(() => void vi.useRealTimers());
    const chosen = today(getLocalTimeZone());
    const paint = async (value: CalendarDate | null) => {
      const view = await mount(calendar({ defaultValue: value, defaultFocusedValue: chosen }), {
        columns: 40,
        rows: 26,
        painted: true,
      });
      return view.cell(String(chosen.day)).background;
    };

    const unpicked = await paint(null);
    await unmountAll();
    expect(await paint(chosen)).not.toBe(unpicked);
  });

  it("still marks the chosen day while disabled", async () => {
    const view = await mount(
      calendar({ isDisabled: true, defaultValue: new CalendarDate(2026, 6, 10) }),
      { columns: 40, rows: 26, painted: true },
    );
    expect(view.cell("10").background).not.toEqual(view.cell("11").background);
  });

  it("ignores every key and press while disabled", async () => {
    const changes: unknown[] = [];
    const view = await open({ isDisabled: true, onChange: (value) => changes.push(value) });
    await view.user.keyboard("{Tab}{Tab}{Tab}");
    expect(focusedDay(view)).toBeNull();
    await view.user.press(day(view, "15"));
    expect(changes).toEqual([]);
    view.getByRole("button", { name: "Next", disabled: true });
  });

  it("shows but does not change the selection while read only", async () => {
    const changes: unknown[] = [];
    const view = await open({ isReadOnly: true, onChange: (value) => changes.push(value) });
    await intoGrid(view);
    await view.user.keyboard("{ArrowRight}{Enter}");
    expect(focusedDay(view)).toBe("11");
    await view.user.press(day(view, "15"));
    expect(changes).toEqual([]);
    view.getByRole("grid", { name: "Date, June 2026", readOnly: true });
  });

  it("is controlled by value and by focusedValue", async () => {
    const view = await mount(
      calendar({ value: new CalendarDate(2026, 6, 3), focusedValue: new CalendarDate(2026, 6, 3) }),
    );
    await view.user.press(day(view, "15"));
    expect(selectedNames(view)).toEqual(["Wednesday, June 3, 2026"]);
  });

  it("reports focus movement through onFocusChange", async () => {
    const focused: string[] = [];
    const view = await open({ onFocusChange: (date) => focused.push(date.toString()) });
    await intoGrid(view);
    await view.user.keyboard("{ArrowRight}{PageDown}");
    expect(focused).toEqual(["2026-06-11", "2026-07-11"]);
  });

  it("autofocuses the focused date when it mounts", async () => {
    const view = await open({ autoFocus: true });
    expect(focusedDay(view)).toBe("10");
  });

  it("shows two months with offset grids and pages by both", async () => {
    const view = await mount(
      calendar(
        { visibleDuration: { months: 2 } },
        h("view", null, grid(), grid({ offset: { months: 1 } })),
      ),
      { columns: 60, rows: 24 },
    );
    expect(view.getByRole("heading", { name: /^June\s.\sJuly 2026$/u })).toMatchObject({
      role: "heading",
    });
    expect(view.getByRole("grid", { name: "Date, June 2026" })).toMatchObject({
      role: "grid",
      name: "Date, June 2026",
    });
    expect(view.getByRole("grid", { name: "Date, July 2026" })).toMatchObject({
      role: "grid",
      name: "Date, July 2026",
    });
    await view.user.press(view.getByText(">"));
    expect(view.getByRole("heading", { name: /^August\s.\sSeptember 2026$/u })).toMatchObject({
      role: "heading",
    });
  });

  it("names the weekdays and starts the week on firstDayOfWeek", async () => {
    const view = await mount(calendar({ firstDayOfWeek: "mon" }, grid({ weekdayStyle: "short" })));
    expect(view.frame().split("\n")).toContainEqual(
      expect.stringMatching(/^\s+Mon\s+Tue\s+Wed\s+Thu\s+Fri\s+Sat\s+Sun$/u),
    );
    view.getByRole("columnheader", { name: "Monday" });
    await intoGrid(view);
    await view.user.keyboard("{Home}");
    expect(focusedDay(view)).toBe("8");
    await view.user.keyboard("{End}");
    expect(focusedDay(view)).toBe("14");
  });

  it("passes the cell's render props to className", async () => {
    const seen: Record<string, boolean | string>[] = [];
    await mount(calendar({}, grid({}, { className: recordJune10(seen) })));
    expect(seen.at(-1)).toEqual({ selected: true, outside: false, formatted: "10" });
  });

  it("passes today and outside-month flags to cell children", async () => {
    const todays: number[] = [];
    const outside: string[] = [];
    // A pinned clock: June 2026 starts on a Monday, so it always has outside-month cells.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 5, 15, 12));
    // No `defaultValue`: the calendar opens on the current month, which is where today is.
    await mount(
      h(
        Calendar<DateValue>,
        { "aria-label": "Date" },
        header(),
        grid({}, { children: tally(todays, outside) }),
      ),
    );
    expect(todays.length).toBeGreaterThan(0);
    expect(outside.length).toBeGreaterThan(0);
  });

  it("survives 200 arrow presses in one go and lands on the right day", async () => {
    const view = await open();
    await intoGrid(view);
    await view.user.keyboard("{ArrowRight}".repeat(200));
    // 200 days after June 10, 2026 is December 27, 2026.
    view.getByRole("heading", { name: "December 2026" });
    expect(focusedDay(view)).toBe("27");
  });

  it("fits a 10-column terminal without throwing", async () => {
    const view = await open();
    await view.user.resize(10, 14);
    expect(view.frame().length).toBeGreaterThan(0);
  });

  it("hovers a cell and reports isHovered", async () => {
    const hovered: string[] = [];
    const view = await mount(
      calendar(
        {},
        grid(
          {},
          {
            className: recordHover(hovered),
          },
        ),
      ),
    );
    await view.user.hover(day(view, "15"));
    expect(hovered).toContain("2026-06-15");
  });

  describe("locales", () => {
    it("de-DE: German months and weekdays, Monday first", async () => {
      const view = await mount(inLocale("de-DE", calendar({}, grid({ weekdayStyle: "short" }))), {
        columns: 40,
        rows: 26,
      });
      view.getByRole("heading", { name: "Juni 2026" });
      view.getByRole("button", { name: "Zurück" });
      view.getByRole("button", { name: "Weiter" });
      view.getByRole("grid", { name: "Date, Juni 2026" });
      view.getByRole("columnheader", { name: "Montag" });
      view.getByRole("gridcell", { name: "Mittwoch, 10. Juni 2026" });
      expect(view.frame().split("\n")).toContainEqual(
        expect.stringMatching(/^\s+Mo\.?\s+Di\.?\s+Mi\.?/u),
      );
      await intoGrid(view);
      await view.user.keyboard("{Home}");
      expect(focusedDay(view)).toBe("8");
    });

    it("ja-JP: Japanese month heading and weekday names, Sunday first", async () => {
      const view = await mount(inLocale("ja-JP", calendar()), { columns: 40, rows: 26 });
      expect(view.getByRole("heading", { name: "2026年6月" })).toMatchObject({
        role: "heading",
        name: "2026年6月",
      });
      expect(view.getByRole("button", { name: "前へ" })).toMatchObject({
        role: "button",
        name: "前へ",
      });
      expect(view.getByRole("button", { name: "次へ" })).toMatchObject({
        role: "button",
        name: "次へ",
      });
      expect(view.getByRole("columnheader", { name: "日曜日" })).toMatchObject({
        role: "columnheader",
        name: "日曜日",
      });
      expect(view.getByRole("gridcell", { name: "2026年6月10日水曜日" })).toMatchObject({
        role: "gridcell",
        name: "2026年6月10日水曜日",
      });
    });

    it("ja-JP with the Japanese calendar: heading and keys use the era calendar", async () => {
      const view = await mount(inLocale("ja-JP-u-ca-japanese", calendar()), {
        columns: 40,
        rows: 26,
      });
      view.getByRole("heading", { name: "令和8年6月" });
      await intoGrid(view);
      await view.user.keyboard("{PageDown}");
      view.getByRole("heading", { name: "令和8年7月" });
      expect(focusedDay(view)).toBe("10");
    });

    it("he-IL (right to left): ArrowLeft moves to the next day", async () => {
      const view = await mount(inLocale("he-IL", calendar()), { columns: 40, rows: 26 });
      view.getByRole("button", { name: "הקודם" });
      view.getByRole("button", { name: "הבא" });
      await intoGrid(view);
      expect(focusedDay(view)).toBe("10");
      await view.user.keyboard("{ArrowLeft}");
      expect(focusedDay(view)).toBe("11");
      await view.user.keyboard("{ArrowRight}{ArrowRight}");
      expect(focusedDay(view)).toBe("9");
    });
  });

  it("names the paging buttons in English for a locale without a translation", async () => {
    const view = await mount(inLocale("fr-FR", calendar()), { columns: 40, rows: 26 });
    expect(view.getByRole("button", { name: "Previous" })).toMatchObject({
      role: "button",
      name: "Previous",
    });
    expect(view.getByRole("button", { name: "Next" })).toMatchObject({
      role: "button",
      name: "Next",
    });
  });

  it("links a description to the calendar", async () => {
    const view = await mount(
      calendar({}, h("view", null, grid(), h(Text, { slot: "description" }, "Pick a day"))),
    );
    expect(view.accessibility().nodes.find((node) => node.role === "group")?.description).toBe(
      "Pick a day",
    );
  });
});

const days: CalendarCellProps["children"] = ({ formattedDate }) => formattedDate;

describe("an invalid calendar", () => {
  afterEach(unmountAll);

  it.each(["cell", "kitty"] as const)("shows its chosen days as errors (%s)", async (renderer) => {
    const fill = async (isInvalid: boolean): Promise<readonly string[]> => {
      const view = await mount(
        h(
          Calendar,
          { "aria-label": "c", defaultValue: new CalendarDate(2026, 6, 10), isInvalid },
          h(
            CalendarGrid,
            null,
            h(CalendarGridBody, {
              children: (date) => h(CalendarCell, { date, children: days }),
            }),
          ),
        ),
        { renderer, columns: 40, rows: 24, painted: true },
      );
      // Unfocused, so that nothing but the choice colours the day.
      const { foreground, background } = view.cell("10");
      await unmountAll();
      return [String(foreground), String(background)];
    };
    expect(await fill(true)).not.toEqual(await fill(false));
  });
});

describe("a read-only calendar", () => {
  afterEach(unmountAll);

  const cells = h(
    CalendarGrid,
    null,
    h(CalendarGridBody, { children: (date) => h(CalendarCell, { date, children: days }) }),
  );

  it.each(["cell", "kitty"] as const)(
    "draws its chosen days apart from days that can be chosen (%s)",
    async (renderer) => {
      const fills = async (
        element: ReactElement,
        labels: readonly string[],
      ): Promise<readonly string[]> => {
        const view = await mount(element, { renderer, columns: 40, rows: 24, painted: true });
        const found = labels.map((label) => {
          const { foreground, background } = view.cell(label);
          return `${String(foreground)} on ${String(background)}`;
        });
        await unmountAll();
        return found;
      };
      const single = (isReadOnly: boolean, isInvalid = false): ReactElement =>
        h(
          Calendar,
          {
            "aria-label": "c",
            defaultValue: new CalendarDate(2026, 6, 10),
            isReadOnly,
            isInvalid,
          },
          cells,
        );
      const [editable] = await fills(single(false), ["10"]);
      const [readOnly] = await fills(single(true), ["10"]);
      const [invalid] = await fills(single(true, true), ["10"]);
      expect(readOnly).not.toBe(editable);
      expect(invalid).not.toBe(readOnly);
      const range = (isReadOnly: boolean): ReactElement =>
        h(
          RangeCalendar,
          {
            "aria-label": "r",
            defaultValue: {
              start: new CalendarDate(2026, 6, 10),
              end: new CalendarDate(2026, 6, 12),
            },
            isReadOnly,
          },
          cells,
        );
      const ends = await fills(range(false), ["10", "11"]);
      const still = await fills(range(true), ["10", "11"]);
      expect(still[0]).not.toBe(ends[0]);
      expect(still[1]).not.toBe(ends[1]);
    },
  );
});

describe("the focused day on cells", () => {
  afterEach(unmountAll);

  it("is underlined, so that it is told from a chosen day of a like colour", async () => {
    const view = await mount(
      h(
        Calendar,
        { "aria-label": "c", defaultValue: new CalendarDate(2026, 6, 10), autoFocus: true },
        h(
          CalendarGrid,
          null,
          h(CalendarGridBody, { children: (date) => h(CalendarCell, { date, children: days }) }),
        ),
      ),
      { columns: 40, rows: 24, painted: true },
    );
    await view.user.keyboard("{ArrowRight}");
    expect(view.cell("11").underline).toBe(true);
    expect(view.cell("10").underline).toBe(false);
  });
});
