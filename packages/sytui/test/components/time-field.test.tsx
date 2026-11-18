import { createElement as h, type ReactElement } from "react";
import { Time } from "@internationalized/date";
import type { TimeValue } from "react-stately/useTimeFieldState";
import { afterEach, describe, expect, it } from "vitest";
import { DateInput, DateSegment } from "../../src/components/date-field/index.ts";
import { TimeField, type TimeFieldProps } from "../../src/components/time-field/index.ts";
import { Button } from "../../src/components/button/button.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form } from "../../src/components/form/form.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import doc from "../../../../showcase/src/docs/time-field/time-field.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const marked = ({ text, isFocused }: { text: string; isFocused: boolean }): string =>
  isFocused ? `[${text}]` : text;

const input = (): ReactElement =>
  h(DateInput, { children: (segment) => h(DateSegment, { segment, children: marked }) });

const field = (
  props: Partial<TimeFieldProps<TimeValue>> = {},
  extra?: ReactElement,
): ReactElement => h(TimeField<TimeValue>, { "aria-label": "Time", ...props }, input(), extra);

async function open(
  props: Partial<TimeFieldProps<TimeValue>> = {},
  locale = "en-US",
): Promise<Mounted> {
  return mount(h(I18nProvider, { locale }, field(props)), { columns: 50, rows: 8 });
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

const spoken = (view: Mounted): Record<string, string | null> =>
  Object.fromEntries(
    view
      .accessibility()
      .nodes.filter((node) => node.role === "spinbutton")
      .map((node) => [node.name, node.value]),
  );

/** The names of the spinbuttons the accessibility tree publishes as invalid. */
const invalidNames = (view: Mounted): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === "spinbutton" && node.state.invalid === true)
    .map((node) => node.name);

async function typeKeys(view: Mounted, keys: string): Promise<void> {
  for (const key of keys) await view.user.keyboard(key);
}

async function pressText(view: Mounted, text: string): Promise<void> {
  const lines = view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  await view.user.pointer({ row, column: lines[row]?.indexOf(text) ?? -1 });
}

const framed = (props: Partial<TimeFieldProps<TimeValue>>): ReactElement =>
  h("view", { className: "flex-col" }, field(props, h(FieldError, null)), h(Button, null, "after"));

describe("TimeField", () => {
  afterEach(unmountAll);

  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/time-field/time-field.doc.tsx", import.meta.url)
      .pathname,
    element: h(
      TimeField<TimeValue>,
      { "aria-label": "Time", defaultValue: new Time(14, 30), hourCycle: 24 },
      h(DateInput),
    ),
    text: "14:30",
    // The hour holds focus and wears the focus colours: the minute is plain field text.
    themeLabel: "30",
    token: "foreground",
  });

  const afternoon = new Time(14, 30);

  it("is a named group of hour, minute and AM/PM spinbuttons", async () => {
    const view = await open({ defaultValue: afternoon });
    view.getByRole("group", { name: "Time" });
    expect(shown(view)).toBe("[2]:30 PM");
    expect(spoken(view)).toEqual({ Hour: "2 PM", Minute: "30", "AM/PM": "PM" });
  });

  it("shows placeholders and says 'Empty' for a segment without a value", async () => {
    const view = await open();
    expect(shown(view)).toBe("[––]:–– AM");
    expect(spoken(view)).toEqual({ Hour: "Empty", Minute: "Empty", "AM/PM": "Empty" });
  });

  it("focuses the first segment on mount, so a leading Tab lands on the second", async () => {
    const view = await open({ defaultValue: afternoon });
    await view.user.keyboard("{Tab}");
    expect(shown(view)).toBe("2:[30] PM");
  });

  it("focuses the pressed segment", async () => {
    const view = await open({ defaultValue: afternoon });
    await pressText(view, "PM");
    expect(shown(view)).toBe("2:30 [PM]");
  });

  it("fills a time by typing digits and AM/PM, reporting a Time", async () => {
    const changes: (TimeValue | null)[] = [];
    const view = await open({ onChange: (value) => changes.push(value) });
    await typeKeys(view, "0930");
    expect(shown(view)).toBe("9:30 [AM]");
    // The hour takes AM from the placeholder, so the time is complete with the minutes.
    expect(changes.at(-1)).toEqual(new Time(9, 30));
    await view.user.keyboard("p");
    expect(changes.at(-1)).toEqual(new Time(21, 30));
  });

  it("moves on after an hour that no second digit could extend", async () => {
    const view = await open({ defaultValue: afternoon });
    await view.user.keyboard("3");
    expect(shown(view)).toBe("3:[30] PM");
    await view.user.keyboard("{ArrowLeft}1");
    expect(shown(view)).toBe("[1]:30 PM");
    await view.user.keyboard("1");
    expect(shown(view)).toBe("11:[30] PM");
  });

  it("types a PM hour as the hour of the afternoon", async () => {
    const changes: (TimeValue | null)[] = [];
    const view = await open({ defaultValue: afternoon, onChange: (v) => changes.push(v) });
    await view.user.keyboard("5");
    expect(changes.at(-1)).toEqual(new Time(17, 30));
  });

  it("steps with the arrows, pages, and jumps with Home and End", async () => {
    const changes: (TimeValue | null)[] = [];
    const view = await open({ defaultValue: afternoon, onChange: (v) => changes.push(v) });
    await view.user.keyboard("{ArrowUp}");
    expect(changes.at(-1)).toEqual(new Time(15, 30));
    await view.user.keyboard("{PageDown}");
    expect(changes.at(-1)).toEqual(new Time(13, 30));
    await view.user.keyboard("{Home}");
    expect(shown(view)).toBe("[12]:30 PM");
    await view.user.keyboard("{End}");
    expect(shown(view)).toBe("[11]:30 PM");
    await view.user.keyboard("{Tab}{ArrowDown}");
    expect(shown(view)).toBe("11:[29] PM");
    // A page first snaps to a multiple of its step.
    await view.user.keyboard("{PageUp}");
    expect(shown(view)).toBe("11:[30] PM");
    await view.user.keyboard("{PageUp}");
    expect(shown(view)).toBe("11:[45] PM");
    await view.user.keyboard("{Home}");
    expect(shown(view)).toBe("11:[00] PM");
    await view.user.keyboard("{End}");
    expect(shown(view)).toBe("11:[59] PM");
  });

  it("removes the last digit with Backspace and clears AM/PM", async () => {
    const view = await open({ defaultValue: afternoon });
    await view.user.keyboard("{Tab}{Backspace}");
    expect(shown(view)).toBe("2:[03] PM");
    await view.user.keyboard("{Backspace}");
    expect(shown(view)).toBe("2:[––] PM");
    await pressText(view, "PM");
    await view.user.keyboard("{Backspace}");
    expect(spoken(view)["AM/PM"]).toBe("Empty");
  });

  it("walks the segments with Left and Right", async () => {
    const view = await open({ defaultValue: afternoon });
    await view.user.keyboard("{ArrowRight}{ArrowRight}");
    expect(shown(view)).toBe("2:30 [PM]");
    await view.user.keyboard("{ArrowLeft}");
    expect(shown(view)).toBe("2:[30] PM");
  });

  it("is controlled by value", async () => {
    const changes: (TimeValue | null)[] = [];
    const view = await open({ value: afternoon, onChange: (v) => changes.push(v) });
    await view.user.keyboard("{ArrowDown}");
    expect(changes).toEqual([new Time(13, 30)]);
    expect(shown(view)).toBe("[2]:30 PM");
  });

  describe("granularity and hour cycle", () => {
    it("shows seconds with granularity second", async () => {
      const view = await open({
        defaultValue: new Time(9, 5, 7),
        granularity: "second",
        hourCycle: 24,
      });
      expect(shown(view)).toBe("[09]:05:07");
      expect(spoken(view)).toEqual({ Hour: "09", Minute: "05", Second: "07" });
    });

    it("shows the hour only with granularity hour", async () => {
      const view = await open({ defaultValue: new Time(9), granularity: "hour" });
      expect(Object.keys(spoken(view))).toEqual(["Hour", "AM/PM"]);
    });

    it("24 hours: no AM/PM and the hour runs to 23", async () => {
      const view = await open({ defaultValue: afternoon, hourCycle: 24 });
      expect(shown(view)).toBe("[14]:30");
      expect(Object.keys(spoken(view))).toEqual(["Hour", "Minute"]);
      await view.user.keyboard("{End}");
      expect(shown(view)).toBe("[23]:30");
      await view.user.keyboard("{Home}");
      expect(shown(view)).toBe("[00]:30");
    });

    it("24 hours: two digits make the hour, 25 starts over with 5", async () => {
      const changes: (TimeValue | null)[] = [];
      const view = await open({ hourCycle: 24, onChange: (v) => changes.push(v) });
      await typeKeys(view, "2");
      expect(shown(view)).toBe("[02]:––");
      await typeKeys(view, "5");
      expect(shown(view)).toBe("05:[––]");
      await typeKeys(view, "45");
      expect(changes.at(-1)).toEqual(new Time(5, 45));
    });

    it("12 hours: an hour above 12 starts over with its last digit", async () => {
      const view = await open({ defaultValue: new Time(9, 5), hourCycle: 12 });
      await typeKeys(view, "1");
      await typeKeys(view, "3");
      expect(shown(view)).toBe("3:[05] AM");
    });

    it("shouldForceLeadingZeros pads the hour", async () => {
      const view = await open({ defaultValue: new Time(9, 5), shouldForceLeadingZeros: true });
      expect(shown(view)).toBe("[09]:05 AM");
    });
  });

  describe("limits and validation", () => {
    it("aria: shows a time outside the range at once, with the message", async () => {
      const view = await mount(
        framed({ validationBehavior: "aria", defaultValue: new Time(15), maxValue: new Time(12) }),
        { columns: 60, rows: 8 },
      );
      expect(invalidNames(view)).toEqual(["Hour", "Minute", "AM/PM"]);
      expect(view.frame()).toContain("Value must be 12:00 PM or earlier.");
    });

    it("aria: follows the edits", async () => {
      const view = await mount(
        framed({ validationBehavior: "aria", defaultValue: new Time(12), maxValue: new Time(12) }),
      );
      expect(invalidNames(view)).toEqual([]);
      await view.user.keyboard("{Tab}{ArrowUp}");
      expect(invalidNames(view)).toEqual(["Hour", "Minute", "AM/PM"]);
    });

    it("native: waits until the field is left", async () => {
      const view = await mount(
        framed({
          validationBehavior: "native",
          defaultValue: new Time(15),
          minValue: new Time(8),
          maxValue: new Time(12),
        }),
        { columns: 60, rows: 8 },
      );
      expect(invalidNames(view)).toEqual([]);
      expect(view.frame()).not.toContain("Value must be");
      await view.user.press(view.getByText("after"));
      expect(invalidNames(view)).toEqual(["Hour", "Minute", "AM/PM"]);
      expect(view.frame()).toContain("Value must be 12:00 PM or earlier.");
    });

    it("follows isInvalid and validate", async () => {
      const forced = await mount(field({ isInvalid: true, defaultValue: afternoon }));
      expect(invalidNames(forced)).toEqual(["Hour", "Minute", "AM/PM"]);
      await forced.unmount();
      const checked = await mount(
        framed({
          validationBehavior: "aria",
          defaultValue: afternoon,
          validate: (time) => ["On the half hour"].filter(() => time.minute === 30),
        }),
      );
      expect(checked.frame()).toContain("On the half hour");
    });
  });

  describe("states", () => {
    it("ignores keys while disabled", async () => {
      const changes: (TimeValue | null)[] = [];
      const view = await open({
        isDisabled: true,
        defaultValue: afternoon,
        onChange: (v) => changes.push(v),
      });
      await view.user.keyboard("{Tab}{ArrowUp}5");
      expect(changes).toEqual([]);
      expect(shown(view)).toBe("2:30 PM");
    });

    it("changes nothing while read only, but lets focus through", async () => {
      const changes: (TimeValue | null)[] = [];
      const view = await open({
        isReadOnly: true,
        defaultValue: afternoon,
        onChange: (v) => changes.push(v),
      });
      await view.user.keyboard("{ArrowUp}5{Backspace}");
      expect(changes).toEqual([]);
      await view.user.keyboard("{ArrowRight}");
      expect(shown(view)).toBe("2:[30] PM");
    });
  });

  describe("in a Form", () => {
    it("submits the time under its name and blocks an invalid one when native", async () => {
      const submitted: unknown[] = [];
      const invalid: unknown[] = [];
      const view = await mount(
        h(
          Form,
          {
            onSubmit: (event) => submitted.push(event.data),
            onInvalid: (event) => invalid.push(event.fields.length),
          },
          field(
            { name: "at", defaultValue: new Time(15), maxValue: new Time(12) },
            h(FieldError, null),
          ),
          h(Button, { type: "submit" }, "Send"),
        ),
        { columns: 60, rows: 8 },
      );
      await view.user.keyboard("{Tab}{Tab}{Tab}{Enter}");
      expect(submitted).toEqual([]);
      expect(invalid).toEqual([1]);
      await view.user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
      await view.user.keyboard("{Tab}{Tab}{Tab}{Enter}");
      expect(submitted).toEqual([{ at: "12:00:00" }]);
    });
  });

  it("reset restores the default time", async () => {
    const view = await mount(
      h(
        Form,
        {},
        field({ name: "at", defaultValue: afternoon }),
        h(Button, { type: "reset" }, "Clear"),
      ),
    );
    await view.user.keyboard("{ArrowUp}");
    expect(shown(view)).toContain("[3]:30 PM");
    await view.user.keyboard("{Tab}{Tab}{Tab}{Enter}");
    expect(shown(view)).toContain("2:30 PM");
  });

  describe("locales", () => {
    it("de-DE: 24 hours with German names", async () => {
      const view = await open({ defaultValue: afternoon }, "de-DE");
      expect(shown(view)).toBe("[14]:30");
      expect(spoken(view)).toEqual({ Stunde: "14 Uhr", Minute: "30" });
      const empty = await open({}, "de-DE");
      expect(spoken(empty)).toEqual({ Stunde: "Leer", Minute: "Leer" });
    });

    it("ja-JP: 24 hours with Japanese names", async () => {
      const view = await open({ defaultValue: afternoon }, "ja-JP");
      expect(shown(view)).toBe("[14]:30");
      expect(Object.keys(spoken(view))).toEqual(["時", "分"]);
    });

    it("he-IL (right to left): the hour is on the right and ArrowLeft goes on to the minute", async () => {
      const view = await open({ defaultValue: afternoon }, "he-IL");
      expect(shown(view)).toBe("30:[14]");
      await view.user.keyboard("{ArrowLeft}");
      expect(shown(view)).toBe("[30]:14");
      await view.user.keyboard("{ArrowRight}");
      expect(shown(view)).toBe("30:[14]");
    });
  });
});
