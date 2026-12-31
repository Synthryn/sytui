import { createElement as h, type ReactElement } from "react";
import {
  CalendarDate,
  CalendarDateTime,
  GregorianCalendar,
  type DateValue,
} from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import {
  DateField,
  DateInput,
  DateSegment,
  type DateFieldProps,
} from "../../src/components/date-field/index.ts";
import { Button } from "../../src/components/button/button.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form } from "../../src/components/form/form.ts";
import { Label } from "../../src/components/label/label.ts";
import { Text } from "../../src/components/text/text.ts";
import dateFieldDoc from "../../../../showcase/src/docs/date-field/date-field.doc.tsx";
import dateInputDoc from "../../../../showcase/src/docs/date-field/date-input.doc.tsx";
import dateSegmentDoc from "../../../../showcase/src/docs/date-field/date-segment.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { inLocale } from "./picker-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** The focused segment shows in brackets: `isFocused` is the host's focus, so this reads real focus. */
const marked = ({ text, isFocused }: { text: string; isFocused: boolean }): string =>
  isFocused ? `[${text}]` : text;

const input = (): ReactElement =>
  h(DateInput, {
    children: (segment) => h(DateSegment, { segment, children: marked }),
  });

const field = (
  props: Partial<DateFieldProps<DateValue>> = {},
  extra?: ReactElement,
): ReactElement => h(DateField<DateValue>, { "aria-label": "Date", ...props }, input(), extra);

async function open(
  props: Partial<DateFieldProps<DateValue>> = {},
  locale = "en-US",
): Promise<Mounted> {
  return mount(inLocale(locale, field(props)), { columns: 50, rows: 8 });
}

const shown = (view: Mounted): string =>
  view
    .frame()
    .split("\n")
    .map((line) =>
      line
        .replaceAll(/[\u2500-\u257f]/gu, " ")
        .trim()
        .replaceAll("\u202f", " "),
    )
    .find((line) => line !== "") ?? "";

/** Presses the cell of the first character of `text` on screen (segments share a text run). */
async function pressText(view: Mounted, text: string): Promise<void> {
  const lines = view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  await view.user.pointer({ row, column: lines[row]?.indexOf(text) ?? -1 });
}

/** Types one key at a time: a run of text goes to the segment focused when it arrives, as a paste does. */
async function typeKeys(view: Mounted, keys: string): Promise<void> {
  for (const key of keys) await view.user.keyboard(key);
}

const spoken = (view: Mounted): Record<string, string | null> =>
  Object.fromEntries(
    view
      .accessibility()
      .nodes.filter((node) => node.role === "spinbutton")
      .map((node) => [node.name, node.value]),
  );

const june10 = new CalendarDate(2026, 6, 10);

const invalidNames = (view: Mounted): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === "spinbutton" && node.state.invalid === true)
    .map((node) => node.name);

const docFile = (name: string): string =>
  new URL(`../../../../showcase/src/docs/date-field/${name}.doc.tsx`, import.meta.url).pathname;

const plain = (): ReactElement =>
  h(
    DateField<DateValue>,
    { "aria-label": "Date", defaultValue: june10 },
    h(Label, null, "Date"),
    h(DateInput),
  );

const formed = (
  behavior: "native" | "aria",
  submitted: unknown[],
  invalid: unknown[],
  props: Partial<DateFieldProps<DateValue>> = {},
): ReactElement =>
  h(
    Form,
    {
      validationBehavior: behavior,
      onSubmit: (event) => submitted.push(event.data),
      onInvalid: (event) => invalid.push(event.fields),
    },
    field({ name: "day", defaultValue: june10, maxValue: june10, ...props }, h(FieldError, null)),
    h(Button, { type: "submit" }, "Send"),
    h(Button, { type: "reset" }, "Clear"),
  );

const withBefore = (props: Partial<DateFieldProps<DateValue>>): ReactElement =>
  h("view", { className: "flex-col" }, field(props, h(FieldError, null)), h(Button, null, "after"));

describe("DateField", () => {
  afterEach(unmountAll);

  describe.each([
    ["DateField", "date-field", dateFieldDoc],
    ["DateInput", "date-input", dateInputDoc],
    ["DateSegment", "date-segment", dateSegmentDoc],
  ] as const)("%s module", (_name, file, doc) => {
    defineLeafCells({
      doc,
      docFile: docFile(file),
      element: plain(),
      text: "6/10/2026",
      // The month holds focus and wears the focus colours: the day is plain field text.
      themeLabel: "10",
      token: "foreground",
    });
  });

  it("is a named group of spinbuttons in the order of the locale", async () => {
    const view = await open({ defaultValue: june10 });
    view.getByRole("group", { name: "Date" });
    expect(shown(view)).toBe("[6]/10/2026");
    expect(spoken(view)).toEqual({ Month: "6 – June", Day: "10", Year: "2026" });
  });

  it("names the group by its Label and describes it by its Text", async () => {
    const view = await mount(
      h(
        DateField<DateValue>,
        { defaultValue: june10 },
        h(Label, null, "Birthday"),
        input(),
        h(Text, { slot: "description" }, "Pick a day"),
      ),
    );
    const group = view.accessibility().nodes.find((node) => node.role === "group");
    expect(group?.name).toBe("Birthday");
    expect(group?.description).toBe("Pick a day");
  });

  it("shows placeholders and says 'Empty' for a segment without a value", async () => {
    const view = await open();
    expect(shown(view)).toBe("[mm]/dd/yyyy");
    expect(spoken(view)).toEqual({ Month: "Empty", Day: "Empty", Year: "Empty" });
  });

  it("focuses the first segment on mount, so a leading Tab lands on the second", async () => {
    const view = await open({ defaultValue: june10 });
    expect(shown(view)).toBe("[6]/10/2026");
    await view.user.keyboard("{Tab}{Tab}");
    expect(shown(view)).toBe("6/[10]/2026");
    await view.user.keyboard("{Shift+Tab}");
    expect(shown(view)).toBe("[6]/10/2026");
  });

  it("focuses the pressed segment", async () => {
    const view = await open({ defaultValue: june10 });
    await pressText(view, "2026");
    expect(shown(view)).toBe("6/10/[2026]");
  });

  it("fills a date by typing digits, moving on when no further digit fits", async () => {
    const changes: unknown[] = [];
    const view = await open({ onChange: (value) => changes.push(value) });
    await view.user.keyboard("6");
    expect(shown(view)).toBe("6/[dd]/yyyy");
    await view.user.keyboard("1");
    expect(shown(view)).toBe("6/[1]/yyyy");
    await view.user.keyboard("0");
    expect(shown(view)).toBe("6/10/[yyyy]");
    expect(changes).toEqual([]);
    await view.user.keyboard("2026");
    // Each year digit makes a complete date: 2, 20, 202, then 2026.
    expect(changes.map(String)).toEqual(["0002-06-10", "0020-06-10", "0202-06-10", "2026-06-10"]);
    expect(spoken(view)).toEqual({ Month: "6 – June", Day: "10", Year: "2026" });
  });

  it("waits for a second digit while the first could start a larger number", async () => {
    const view = await open({ defaultValue: june10 });
    await view.user.keyboard("1");
    expect(shown(view)).toBe("[1]/10/2026");
    await view.user.keyboard("2");
    expect(shown(view)).toBe("12/[10]/2026");
  });

  it("ignores a typed letter in a number segment and lets Backspace remove digits", async () => {
    const view = await open({ defaultValue: june10 });
    await view.user.keyboard("x");
    expect(shown(view)).toBe("[6]/10/2026");
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("{Backspace}");
    expect(shown(view)).toBe("6/10/[202]");
    await view.user.keyboard("{Backspace}{Backspace}{Backspace}");
    expect(shown(view)).toBe("6/10/[yyyy]");
  });

  it("steps with the arrow keys and wraps at the ends", async () => {
    const changes: (DateValue | null)[] = [];
    const view = await open({ defaultValue: june10, onChange: (value) => changes.push(value) });
    await view.user.keyboard("{ArrowUp}");
    expect(shown(view)).toBe("[7]/10/2026");
    await view.user.keyboard("{ArrowDown}{ArrowDown}");
    expect(shown(view)).toBe("[5]/10/2026");
    await view.user.keyboard("{ArrowDown}".repeat(5));
    expect(shown(view)).toBe("[12]/10/2026");
    // A month wraps within its year.
    expect(changes.at(-1)?.toString()).toBe("2026-12-10");
  });

  it("steps by a page with PageUp and PageDown", async () => {
    const view = await open({ defaultValue: june10 });
    await view.user.keyboard("{PageUp}");
    expect(shown(view)).toBe("[8]/10/2026");
    await view.user.keyboard("{Tab}{PageDown}");
    expect(shown(view)).toBe("8/[3]/2026");
    await view.user.keyboard("{Tab}{PageUp}");
    // A year pages to the next multiple of five.
    expect(shown(view)).toBe("8/3/[2030]");
  });

  it("jumps to the ends of a segment with Home and End", async () => {
    const view = await open({ defaultValue: june10 });
    await view.user.keyboard("{Home}");
    expect(shown(view)).toBe("[1]/10/2026");
    await view.user.keyboard("{End}");
    expect(shown(view)).toBe("[12]/10/2026");
    await view.user.keyboard("{Tab}{End}");
    expect(shown(view)).toBe("12/[31]/2026");
  });

  it("moves between segments with Left and Right and stops at the ends", async () => {
    const view = await open({ defaultValue: june10 });
    await view.user.keyboard("{ArrowRight}{ArrowRight}");
    expect(shown(view)).toBe("6/10/[2026]");
    await view.user.keyboard("{ArrowLeft}");
    expect(shown(view)).toBe("6/[10]/2026");
  });

  it("keeps a digit sequence apart from the next segment when arrowing away", async () => {
    const view = await open({ defaultValue: june10 });
    await view.user.keyboard("1{ArrowRight}{ArrowLeft}2");
    expect(shown(view)).toBe("2/[10]/2026");
  });

  it("constrains a day that does not exist when the field is left", async () => {
    const changes: (DateValue | null)[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        field({ onChange: (v) => changes.push(v) }),
        h(Button, null, "after"),
      ),
    );
    await view.user.keyboard("2");
    await view.user.keyboard("31");
    await view.user.keyboard("2026");
    expect(changes).toEqual([]);
    expect(shown(view)).toBe("2/31/[2026]");
    await view.user.press(view.getByText("after"));
    expect(changes.map(String)).toEqual(["2026-02-28"]);
    expect(shown(view)).toContain("2/28/2026");
  });

  it("is controlled by value", async () => {
    const changes: (DateValue | null)[] = [];
    const view = await open({ value: june10, onChange: (value) => changes.push(value) });
    await view.user.keyboard("{ArrowUp}");
    expect(changes.map(String)).toEqual(["2026-07-10"]);
    expect(shown(view)).toBe("[6]/10/2026");
  });

  it("keeps the type of a date-time value and offers hours, minutes and AM/PM", async () => {
    const changes: (DateValue | null)[] = [];
    const view = await open({
      defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30),
      onChange: (value) => changes.push(value),
    });
    expect(shown(view)).toBe("[6]/10/2026, 2:30 PM");
    expect(Object.keys(spoken(view))).toEqual(["Month", "Day", "Year", "Hour", "Minute", "AM/PM"]);
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{ArrowUp}");
    expect(shown(view)).toBe("6/10/2026, [3]:30 PM");
    expect(changes.at(-1)).toEqual(new CalendarDateTime(2026, 6, 10, 15, 30));
  });

  describe("granularity", () => {
    it("minute adds hour, minute and AM/PM to a plain date", async () => {
      const view = await open({ granularity: "minute" });
      expect(Object.keys(spoken(view))).toEqual([
        "Month",
        "Day",
        "Year",
        "Hour",
        "Minute",
        "AM/PM",
      ]);
    });

    it("second adds seconds", async () => {
      const view = await open({ granularity: "second", hourCycle: 24 });
      expect(shown(view)).toBe("[mm]/dd/yyyy, ––:––:––");
    });

    it("hour shows no minutes", async () => {
      const view = await open({
        granularity: "hour",
        defaultValue: new CalendarDateTime(2026, 6, 10, 9),
      });
      expect(Object.keys(spoken(view))).toEqual(["Month", "Day", "Year", "Hour", "AM/PM"]);
    });
  });

  describe("hour cycle", () => {
    const dateTime = new CalendarDateTime(2026, 6, 10, 14, 30);

    it("24 shows the hour of the day and no AM/PM", async () => {
      const view = await open({ defaultValue: dateTime, hourCycle: 24 });
      expect(shown(view)).toBe("[6]/10/2026, 14:30");
      expect(Object.keys(spoken(view))).not.toContain("AM/PM");
    });

    it("12 reads typed hours as the hour of the half day", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open({
        defaultValue: new CalendarDateTime(2026, 6, 10, 9, 5),
        hourCycle: 12,
        onChange: (value) => changes.push(value),
      });
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
      await view.user.keyboard("3");
      expect(changes.at(-1)).toEqual(new CalendarDateTime(2026, 6, 10, 3, 5));
      await view.user.keyboard("{ArrowLeft}1");
      expect(shown(view)).toContain("[1]:05");
      await view.user.keyboard("2");
      expect(changes.at(-1)).toEqual(new CalendarDateTime(2026, 6, 10, 0, 5));
    });

    it("12 keeps a PM hour in the afternoon when typed over", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open({
        defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30),
        hourCycle: 12,
        onChange: (value) => changes.push(value),
      });
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}");
      await view.user.keyboard("5");
      expect(changes.at(-1)).toEqual(new CalendarDateTime(2026, 6, 10, 17, 30));
    });

    it("types a and p into AM/PM and moves on", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open({
        defaultValue: new CalendarDateTime(2026, 6, 10, 9, 30),
        onChange: (value) => changes.push(value),
      });
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}");
      expect(shown(view)).toContain("[AM]");
      await view.user.keyboard("p");
      expect(changes.at(-1)).toEqual(new CalendarDateTime(2026, 6, 10, 21, 30));
      await pressText(view, "PM");
      await view.user.keyboard("a");
      expect(changes.at(-1)).toEqual(new CalendarDateTime(2026, 6, 10, 9, 30));
      await pressText(view, "AM");
      await view.user.keyboard("z");
      expect(changes).toHaveLength(2);
    });

    it("steps AM/PM with the arrow keys and clears it with Backspace", async () => {
      const view = await open({ defaultValue: new CalendarDateTime(2026, 6, 10, 9, 30) });
      await pressText(view, "AM");
      await view.user.keyboard("{ArrowUp}");
      expect(shown(view)).toContain("[PM]");
      await view.user.keyboard("{Backspace}");
      expect(shown(view)).toContain("[AM]");
      expect(spoken(view)["AM/PM"]).toBe("Empty");
    });
  });

  describe("limits and validation", () => {
    it("wraps a segment within minValue and maxValue by arrow key", async () => {
      const view = await open({
        defaultValue: june10,
        minValue: new CalendarDate(2026, 6, 8),
        maxValue: new CalendarDate(2026, 6, 12),
      });
      await view.user.keyboard("{Tab}{Tab}{ArrowUp}{ArrowUp}{ArrowUp}");
      // The day is limited by the range through validity only; the segment itself runs to 31.
      expect(shown(view)).toBe("6/[13]/2026");
    });

    it("aria: shows a value outside the range as invalid at once, with the message", async () => {
      const view = await mount(
        withBefore({
          validationBehavior: "aria",
          defaultValue: new CalendarDate(2026, 6, 20),
          maxValue: june10,
        }),
        { columns: 60, rows: 8 },
      );
      expect(invalidNames(view)).toEqual(["Month", "Day", "Year"]);
      const group = view.accessibility().nodes.find((node) => node.role === "group");
      expect(group?.description).toBe("Value must be 6/10/2026 or earlier.");
      expect(view.frame()).toContain("Value must be 6/10/2026 or earlier.");
    });

    it("aria: turns invalid and valid again as the value is edited", async () => {
      const view = await mount(
        withBefore({ validationBehavior: "aria", defaultValue: june10, maxValue: june10 }),
      );
      expect(invalidNames(view)).toEqual([]);
      await view.user.keyboard("{Tab}{ArrowUp}");
      expect(invalidNames(view)).toEqual(["Month", "Day", "Year"]);
      await view.user.keyboard("{ArrowDown}");
      expect(invalidNames(view)).toEqual([]);
    });

    it("native: holds the error back until the field is left", async () => {
      const view = await mount(
        withBefore({
          validationBehavior: "native",
          defaultValue: new CalendarDate(2026, 6, 20),
          maxValue: june10,
        }),
        { columns: 60, rows: 8 },
      );
      expect(invalidNames(view)).toEqual([]);
      await view.user.keyboard("{ArrowUp}");
      expect(invalidNames(view)).toEqual([]);
      expect(view.frame()).not.toContain("Value must be");
      await view.user.press(view.getByText("after"));
      expect(invalidNames(view)).toEqual(["Month", "Day", "Year"]);
      expect(view.frame()).toContain("Value must be 6/10/2026 or earlier.");
    });

    it("native is the default", async () => {
      const view = await mount(
        withBefore({ defaultValue: new CalendarDate(2026, 6, 20), maxValue: june10 }),
      );
      expect(invalidNames(view)).toEqual([]);
      await view.user.press(view.getByText("after"));
      expect(invalidNames(view)).toEqual(["Month", "Day", "Year"]);
    });

    it("flags an unavailable date and says so", async () => {
      const view = await mount(
        withBefore({
          validationBehavior: "aria",
          defaultValue: june10,
          isDateUnavailable: (date) => date.day === 10,
        }),
        { columns: 60, rows: 8 },
      );
      expect(invalidNames(view)).toEqual(["Month", "Day", "Year"]);
      expect(view.frame()).toContain("Selected date unavailable.");
    });

    it("follows isInvalid and validate", async () => {
      const forced = await mount(field({ isInvalid: true, defaultValue: june10 }));
      expect(invalidNames(forced)).toEqual(["Month", "Day", "Year"]);
      await forced.unmount();
      const checked = await mount(
        withBefore({
          validationBehavior: "aria",
          defaultValue: june10,
          validate: (date) => ["Not the tenth"].filter(() => date.day === 10),
        }),
      );
      expect(checked.frame()).toContain("Not the tenth");
    });
  });

  describe("states", () => {
    it("ignores keys while disabled and keeps its segments out of the Tab walk", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open({
        isDisabled: true,
        defaultValue: june10,
        onChange: (v) => changes.push(v),
      });
      await view.user.keyboard("{Tab}{ArrowUp}5");
      expect(changes).toEqual([]);
      expect(shown(view)).toBe("6/10/2026");
      expect(
        view
          .accessibility()
          .nodes.filter((n) => n.role === "spinbutton")
          .every((n) => n.state.disabled),
      ).toBe(true);
    });

    it("shows a read-only value, lets focus through, and changes nothing", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open({
        isReadOnly: true,
        defaultValue: june10,
        onChange: (v) => changes.push(v),
      });
      await view.user.keyboard("{ArrowUp}5{Backspace}");
      expect(changes).toEqual([]);
      expect(shown(view)).toBe("[6]/10/2026");
      await view.user.keyboard("{ArrowRight}");
      expect(shown(view)).toBe("6/[10]/2026");
    });
  });

  describe("locales", () => {
    it("de-DE: day, month, year with German names and placeholders", async () => {
      const view = await open({ defaultValue: june10 }, "de-DE");
      expect(shown(view)).toBe("[10].6.2026");
      expect(spoken(view)).toEqual({ Tag: "10", Monat: "6 – Juni", Jahr: "2026" });
      const empty = await open({}, "de-DE");
      expect(shown(empty)).toBe("[tt].mm.jjjj");
      expect(spoken(empty)).toEqual({ Tag: "Leer", Monat: "Leer", Jahr: "Leer" });
    });

    it("de-DE: typing runs through day, month, year and uses 24 hours", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open({ onChange: (value) => changes.push(value) }, "de-DE");
      await typeKeys(view, "10062026");
      expect(changes.at(-1)).toEqual(june10);
      const time = await open({ defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30) }, "de-DE");
      expect(shown(time)).toBe("[10].6.2026, 14:30");
    });

    it("ja-JP: year first, with Japanese names", async () => {
      const view = await open({ defaultValue: june10 }, "ja-JP");
      expect(shown(view)).toBe("[2026]/6/10");
      expect(spoken(view)).toEqual({ 年: "2026", 月: "6 – 6月", 日: "10" });
      const empty = await open({}, "ja-JP");
      expect(shown(empty)).toBe("[年]/月/日");
      expect(spoken(empty)).toEqual({ 年: "空", 月: "空", 日: "空" });
    });

    it("ja-JP: a time is in 24 hours", async () => {
      const view = await open({ defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30) }, "ja-JP");
      expect(shown(view)).toBe("[2026]/6/10 14:30");
    });

    it("he-IL (right to left): the date stays day.month.year from the left", async () => {
      const view = await open({ defaultValue: june10 }, "he-IL");
      expect(shown(view)).toBe("[10].6.2026");
      expect(spoken(view)).toEqual({ יום: "10", חודש: "6 – יוני", שנה: "2026" });
      await view.user.keyboard("{ArrowRight}");
      expect(shown(view)).toBe("10.[6].2026");
      await view.user.keyboard("{ArrowLeft}");
      expect(shown(view)).toBe("[10].6.2026");
    });
  });

  describe("era", () => {
    it("types the first letter of an era and moves on to the year", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open(
        { defaultValue: june10, onChange: (v) => changes.push(v) },
        "ja-JP-u-ca-japanese",
      );
      expect(shown(view)).toBe("[R]8/6/10");
      expect(spoken(view)).toEqual({ 時代: "R", 年: "8", 月: "6 – 6月", 日: "10" });
      await view.user.keyboard("h");
      expect(shown(view)).toBe("H[8]/6/10");
      expect(changes.at(-1)?.toString()).toBe("1996-06-10");
      await view.user.keyboard("{ArrowDown}");
      expect(shown(view)).toBe("H[7]/6/10");
    });

    it("ignores a letter no era starts with, steps with the arrow keys and clears with Backspace", async () => {
      const view = await open({ defaultValue: june10 }, "ja-JP-u-ca-japanese");
      await view.user.keyboard("q");
      expect(shown(view)).toBe("[R]8/6/10");
      await view.user.keyboard("{ArrowDown}");
      expect(shown(view)).toBe("[H]8/6/10");
      await view.user.keyboard("{Backspace}");
      expect(spoken(view)["時代"]).toBe("空");
    });

    it("shows BC for a Gregorian date before the common era and types a/b over it", async () => {
      const changes: (DateValue | null)[] = [];
      const view = await open({
        defaultValue: new CalendarDate(new GregorianCalendar(), "BC", 5, 3, 7),
        onChange: (v) => changes.push(v),
      });
      expect(shown(view)).toBe("[3]/7/5 BC");
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}a");
      expect(changes.at(-1)).toEqual(new CalendarDate(5, 3, 7));
    });
  });

  describe("in a Form", () => {
    it("submits its value under its name", async () => {
      const submitted: unknown[] = [];
      const view = await mount(formed("native", submitted, []));
      await view.user.press(view.getByText("Send"));
      expect(submitted).toEqual([{ day: "2026-06-10" }]);
    });

    it("native: blocks the submit of an invalid value, shows the error and focuses the field", async () => {
      const submitted: unknown[] = [];
      const invalid: unknown[] = [];
      const view = await mount(
        formed("native", submitted, invalid, { defaultValue: new CalendarDate(2026, 6, 20) }),
        { columns: 60, rows: 8 },
      );
      expect(view.frame()).not.toContain("Value must be");
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Enter}");
      expect(submitted).toEqual([]);
      expect(invalid).toEqual([
        [{ name: "day", validationErrors: ["Value must be 6/10/2026 or earlier."] }],
      ]);
      expect(view.frame()).toContain("Value must be 6/10/2026 or earlier.");
      expect(shown(view)).toContain("[6]");
    });

    it("aria: shows the error live and never blocks the submit", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        formed("aria", submitted, [], { defaultValue: new CalendarDate(2026, 6, 20) }),
        { columns: 60, rows: 8 },
      );
      expect(view.frame()).toContain("Value must be 6/10/2026 or earlier.");
      await view.user.press(view.getByText("Send"));
      expect(submitted).toEqual([{ day: "2026-06-20" }]);
    });

    it("shows the server's errors for its name", async () => {
      const view = await mount(
        h(
          Form,
          { validationErrors: { day: "Taken" } },
          field({ name: "day", defaultValue: june10 }, h(FieldError, null)),
        ),
      );
      expect(view.frame()).toContain("Taken");
    });

    it("keeps a server error through submits that edited nothing", async () => {
      const submitted: unknown[] = [];
      const view = await mount(
        h(
          Form,
          { validationErrors: { day: "Taken" }, onSubmit: (event) => submitted.push(event.data) },
          field({ name: "day", defaultValue: june10 }, h(FieldError, null)),
          h(Button, { type: "submit" }, "Send"),
        ),
        { columns: 60, rows: 8 },
      );
      // Out of the field to the button, then a second time: a blocked submit focuses the field.
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Enter}");
      await view.user.press(view.getByRole("button", { name: "Send" }));
      expect(submitted).toEqual([]);
      expect(view.frame()).toContain("Taken");
      await view.user.keyboard("{ArrowUp}");
      await view.user.press(view.getByRole("button", { name: "Send" }));
      expect(submitted).toEqual([{ day: "2026-07-10" }]);
    });

    it("reset restores the default value and clears the error", async () => {
      const view = await mount(
        formed("native", [], [], { defaultValue: new CalendarDate(2026, 6, 20) }),
        { columns: 60, rows: 8 },
      );
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Enter}");
      expect(view.frame()).toContain("Value must be");
      await view.user.keyboard("{ArrowUp}");
      expect(shown(view)).toContain("[7]/20/2026");
      await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Enter}");
      expect(shown(view)).toContain("6/20/2026");
      expect(view.frame()).not.toContain("Value must be");
    });
  });

  describe("composition", () => {
    it("hands the render props of a segment to className and children", async () => {
      const seen: string[] = [];
      const view = await mount(
        h(
          DateField<DateValue>,
          { "aria-label": "Date" },
          h(DateInput, {
            children: (segment) =>
              h(DateSegment, {
                segment,
                className: (values) => {
                  seen.push(
                    `${values.type}:${String(values.isPlaceholder)}:${String(values.isFocused)}`,
                  );
                  return "px-0";
                },
              }),
          }),
        ),
      );
      expect(seen).toContain("month:true:true");
      expect(seen).toContain("day:true:false");
      expect(seen).toContain("literal:false:false");
      expect(view.frame()).toContain("mm/dd/yyyy");
    });

    it("reads its state from a DateField only", async () => {
      await expect(mount(h(DateInput, null))).rejects.toThrow("DateInput must be rendered inside");
    });
  });
});

describe("a press on the padding of a date field", () => {
  afterEach(unmountAll);

  it("focuses the part of the date nearest to the pointer", async () => {
    const view = await open();
    const row = view
      .frame()
      .split("\n")
      .findIndex((line) => line.includes("yyyy"));
    await view.user.pointer({ row, column: 30 });
    expect(shown(view)).toContain("[yyyy]");
  });
});

describe("a date and time in a right-to-left locale", () => {
  afterEach(unmountAll);

  const at = new CalendarDateTime(2026, 6, 10, 14, 5);

  it("keeps each number left to right and moves the arrows as drawn", async () => {
    const view = await open({ defaultValue: at }, "he-IL");

    expect(shown(view)).toContain("14:05");
    expect(shown(view)).toContain("10].6.2026");

    await view.user.keyboard("{ArrowRight}");

    expect(shown(view)).toContain("[6]");
  });

  it("prints no direction marks in an Arabic date", async () => {
    const view = await open({ defaultValue: at }, "ar-EG");

    expect(shown(view)).not.toContain("200F");
  });
});

describe("a focused part of an empty DateField", () => {
  afterEach(unmountAll);

  it("is written in the colour of the focus, not muted like the empty parts beside it", async () => {
    const view = await mount(
      h(DateField, { "aria-label": "Date", autoFocus: true }, h(DateInput)),
      { columns: 40, rows: 6, painted: true },
    );
    await view.user.keyboard("{Tab}");
    expect(view.cell("mm").foreground).not.toEqual(view.cell("yyyy").foreground);
  });
});
