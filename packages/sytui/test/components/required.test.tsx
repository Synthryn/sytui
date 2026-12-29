import { createElement as h, type ReactElement } from "react";
import { CalendarDate, Time, type DateValue } from "@internationalized/date";
import type { TimeValue } from "react-stately/useTimeFieldState";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Calendar } from "../../src/components/calendar/index.ts";
import { DateField } from "../../src/components/date-field/index.ts";
import { DatePicker } from "../../src/components/date-picker/index.ts";
import { DateRangePicker } from "../../src/components/date-range-picker/index.ts";
import { Dialog } from "../../src/components/dialog/dialog.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form } from "../../src/components/form/form.ts";
import { Group } from "../../src/components/group/group.ts";
import { Popover } from "../../src/components/popover/popover.ts";
import { RangeCalendar } from "../../src/components/range-calendar/index.ts";
import { TimeField } from "../../src/components/time-field/index.ts";
import { calendarParts, inLocale, input, nodesOf } from "./picker-support.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { columns: 70, rows: 20 };

const MESSAGES = {
  "en-US": "Please fill out this field.",
  "de-DE": "Bitte füllen Sie dieses Feld aus.",
} as const;

type Behavior = "native" | "aria";

interface Case {
  readonly name: string;
  /** The component, empty by default; `filled` gives it a value. */
  readonly build: (behavior: Behavior, filled: boolean) => ReactElement;
}

const june = (day: number): CalendarDate => new CalendarDate(2026, 6, day);

const CASES: readonly Case[] = [
  {
    name: "DateField",
    build: (validationBehavior, filled) =>
      h(
        DateField<DateValue>,
        {
          "aria-label": "Date",
          name: "day",
          autoFocus: true,
          isRequired: true,
          validationBehavior,
          ...(filled ? { defaultValue: june(10) } : {}),
        },
        input(),
        h(FieldError),
      ),
  },
  {
    name: "TimeField",
    build: (validationBehavior, filled) =>
      h(
        TimeField<TimeValue>,
        {
          "aria-label": "Time",
          name: "at",
          autoFocus: true,
          isRequired: true,
          validationBehavior,
          ...(filled ? { defaultValue: new Time(9, 30) } : {}),
        },
        input(),
        h(FieldError),
      ),
  },
  {
    name: "DatePicker",
    build: (validationBehavior, filled) =>
      h(
        DatePicker<DateValue>,
        {
          "aria-label": "Date",
          name: "day",
          autoFocus: true,
          isRequired: true,
          validationBehavior,
          ...(filled ? { defaultValue: june(10) } : {}),
        },
        h(Group, { className: "flex" }, input(), h(Button, null, "v")),
        h(FieldError),
        h(Popover, null, h(Dialog, null, h(Calendar, null, ...calendarParts()))),
      ),
  },
  {
    name: "DateRangePicker",
    build: (validationBehavior, filled) =>
      h(
        DateRangePicker<DateValue>,
        {
          "aria-label": "Stay",
          autoFocus: true,
          startName: "from",
          endName: "to",
          isRequired: true,
          validationBehavior,
          ...(filled ? { defaultValue: { start: june(10), end: june(12) } } : {}),
        },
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
      ),
  },
];

/** A native-validation `Form` around the component. */
function formed(
  locale: string,
  element: ReactElement,
  submitted: unknown[],
  invalid: number[],
): ReactElement {
  return inLocale(
    locale,
    h(
      Form,
      {
        onSubmit: (event) => submitted.push(event.data),
        onInvalid: (event) => invalid.push(event.fields.length),
      },
      // Above the field: the message that a blur shows must not move the button under the pointer.
      h(Button, { type: "submit" }, "Go"),
      element,
    ),
  );
}

describe.each(CASES)("$name isRequired", ({ build }) => {
  afterEach(unmountAll);

  describe.each(Object.entries(MESSAGES))("in %s", (locale, message) => {
    it("native: an empty value blocks the submit and shows the localized message", async () => {
      const submitted: unknown[] = [];
      const invalid: number[] = [];
      const view = await mount(formed(locale, build("native", false), submitted, invalid), SIZE);
      expect(view.frame()).not.toContain(message);
      await view.user.press(view.getByText("Go"));
      expect(submitted).toEqual([]);
      expect(invalid).toEqual([1]);
      expect(view.frame()).toContain(message);
      expect(nodesOf(view, "spinbutton").some((node) => node.state.invalid === true)).toBe(true);
    });

    it("native: a value submits without a message", async () => {
      const submitted: unknown[] = [];
      const view = await mount(formed(locale, build("native", true), submitted, []), SIZE);
      await view.user.press(view.getByText("Go"));
      expect(submitted).toHaveLength(1);
      expect(view.frame()).not.toContain(message);
    });

    it("aria: only publishes the requirement, shows nothing and never blocks the submit", async () => {
      const submitted: unknown[] = [];
      const view = await mount(formed(locale, build("aria", false), submitted, []), SIZE);
      expect(view.frame()).not.toContain(message);
      await view.user.press(view.getByText("Go"));
      expect(submitted).toHaveLength(1);
      expect(view.frame()).not.toContain(message);
    });
  });

  const beside = (): ReactElement =>
    inLocale(
      "en-US",
      h("view", { className: "flex-col" }, h(Button, null, "next"), build("native", false)),
    );

  it("native: leaving a field that was emptied again shows the message before any submit", async () => {
    const view = await mount(beside(), SIZE);
    await view.user.keyboard("1");
    await view.user.keyboard("{Backspace}");
    expect(view.frame()).not.toContain(MESSAGES["en-US"]);
    await view.user.press(view.getByText("next"));
    expect(view.frame()).toContain(MESSAGES["en-US"]);
  });

  it("native: leaving an untouched empty field shows no message", async () => {
    const view = await mount(beside(), SIZE);
    await view.user.press(view.getByText("next"));
    expect(view.frame()).not.toContain(MESSAGES["en-US"]);
  });
});
