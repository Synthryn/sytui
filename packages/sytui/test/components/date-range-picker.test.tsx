import { createElement as h, type ReactElement } from "react";
import { CalendarDate, type DateValue } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { Dialog } from "../../src/components/dialog/dialog.ts";
import { Form } from "../../src/components/form/form.ts";
import { Group } from "../../src/components/group/group.ts";
import { Popover } from "../../src/components/popover/popover.ts";
import { RangeCalendar } from "../../src/components/range-calendar/index.ts";
import {
  DateRangePicker,
  type DateRangePickerProps,
} from "../../src/components/date-range-picker/index.ts";
import { calendarParts, firstLine, focusedDay, input } from "./picker-support.ts";
import doc from "../../src/components/date-range-picker/date-range-picker.doc.ts";
import { checkDoc } from "./check-doc.ts";
import { mount, unmountAll } from "./support.ts";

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
    h(Popover, null, h(Dialog, null, h(RangeCalendar, null, ...calendarParts()))),
  );

const june = (day: number): CalendarDate => new CalendarDate(2026, 6, day);
const SIZE = { columns: 60, rows: 20 };

describe("DateRangePicker", () => {
  afterEach(unmountAll);

  it("matches its doc module", async () => {
    const checked = await checkDoc(
      doc,
      new URL("../../src/components/date-range-picker/date-range-picker.doc.ts", import.meta.url)
        .pathname,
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
    expect(firstLine(view)).toMatch(/^\[6\]\/10\/2026\s+(- )?6\/12\/2026$/u);
    await view.user.keyboard("{Alt+ArrowDown}");
    expect(focusedDay(view)).toBe("10");
    await view.user.keyboard("{Enter}{ArrowRight}{ArrowRight}{Enter}");
    expect(seen).toEqual(["2026-06-10..2026-06-12"]);
    expect(view.queryByRole("dialog")).toBeNull();
  });

  it("submits the start and end under their names", async () => {
    let data: Record<string, string> = {};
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
    await view.user.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}{Enter}");
    expect(data).toEqual({ from: "2026-06-10", to: "2026-06-12" });
  });
});
