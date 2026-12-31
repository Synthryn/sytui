import { createElement as h } from "react";
import { CalendarDate, Time } from "@internationalized/date";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/button.ts";
import { DateField, DateInput, DateSegment } from "../../src/components/date-field/index.ts";
import { TimeField } from "../../src/components/time-field/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const marked = ({ text, isFocused }: { text: string; isFocused: boolean }): string =>
  isFocused ? `[${text}]` : text;

const form = async (isInvalid = false): Promise<Mounted> =>
  mount(
    h(
      "view",
      { className: "flex-col" },
      h(Button, null, "before"),
      h(
        TimeField,
        { "aria-label": "Time", defaultValue: new Time(14, 30), isInvalid },
        h(DateInput, {
          children: (segment) => h(DateSegment, { segment, children: marked }),
        }),
      ),
      h(Button, null, "after"),
    ),
    { columns: 50, rows: 10, painted: true },
  );

const focused = (view: Mounted): string | null => /\[([^\]]*)\]/u.exec(view.frame())?.[1] ?? null;

const where = (view: Mounted, text: string): { row: number; column: number } => {
  const lines = view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  return { row, column: lines[row]?.indexOf(text) ?? -1 };
};

async function press(view: Mounted, text: string): Promise<void> {
  const at = where(view, text);
  await view.user.pointer({ ...at, action: "down" });
  await view.user.pointer({ ...at, action: "up" });
}

describe("date segment focus", () => {
  afterEach(unmountAll);

  it("a click focuses the segment under it, and a click elsewhere leaves the field", async () => {
    const view = await form();
    await press(view, "30");
    expect(focused(view)).toBe("30");
    await press(view, "2");
    expect(focused(view)).toBe("2");
    await press(view, "after");
    expect(focused(view)).toBeNull();
  });

  it("Tab and Shift+Tab leave the field from the last and the first segment", async () => {
    const view = await form();
    await press(view, "30");
    await view.user.keyboard("{Tab}{Tab}");
    expect(focused(view)).toMatch(/^[AP]M$/u);
    await view.user.keyboard("{Tab}");
    expect(focused(view)).toBeNull();
    await view.user.keyboard("{Shift+Tab}");
    expect(focused(view)).toMatch(/^[AP]M$/u);
    await press(view, "2");
    await view.user.keyboard("{Shift+Tab}{Shift+Tab}");
    expect(focused(view)).toBeNull();
  });

  it("a hovered segment paints apart from an idle one", async () => {
    const view = await form();
    const { row, column } = where(view, "30");
    const idle = view.cellAt(row, column).background;
    await view.user.pointer({ row, column, action: "move" });
    expect(view.cellAt(row, column).background).not.toEqual(idle);
    await view.user.pointer({ ...where(view, "after"), action: "move" });
    expect(view.cellAt(row, column).background).toEqual(idle);
  });

  it("a segment that takes focus repaints nothing outside the field", async () => {
    const view = await form();
    const beforeRow = where(view, "before");
    const afterRow = where(view, "after");
    const paint = () => [
      view.cellAt(beforeRow.row, beforeRow.column),
      view.cellAt(afterRow.row, afterRow.column),
    ];
    const idle = paint();
    await press(view, "30");
    expect(paint()).toEqual(idle);
    await press(view, "after");
    expect(focused(view)).toBeNull();
    expect(view.cellAt(beforeRow.row, beforeRow.column)).toEqual(idle[0]);
  });

  it("a date field with three segments can be left by Tab, Shift+Tab and a click", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Button, null, "before"),
        h(
          DateField,
          { "aria-label": "Date", defaultValue: new CalendarDate(2026, 6, 10) },
          h(DateInput, {
            children: (segment) => h(DateSegment, { segment, children: marked }),
          }),
        ),
        h(Button, null, "after"),
      ),
      { columns: 50, rows: 10, painted: true },
    );
    await press(view, "10");
    expect(focused(view)).toBe("10");
    await view.user.keyboard("{Tab}{Tab}");
    expect(focused(view)).toBe("2026");
    await view.user.keyboard("{Tab}");
    expect(focused(view)).toBeNull();
    await view.user.keyboard("{Shift+Tab}");
    expect(focused(view)).toBe("2026");
    await view.user.keyboard("{Shift+Tab}{Shift+Tab}");
    expect(focused(view)).toBe("6");
    await view.user.keyboard("{Shift+Tab}");
    expect(focused(view)).toBeNull();
    await press(view, "2026");
    await press(view, "before");
    expect(focused(view)).toBeNull();
  });
});

describe("a date part under the pointer", () => {
  afterEach(unmountAll);

  it.each([
    ["a valid", false],
    ["an invalid", true],
  ])("keeps the focus colours while hovered, in %s field", async (_name, isInvalid) => {
    const view = await form(isInvalid);
    await press(view, "30");
    const at = where(view, "30");
    const colours = (): string => {
      const { foreground, background } = view.cellAt(at.row, at.column + 1);
      return `${String(foreground)} on ${String(background)}`;
    };
    await view.user.pointer({ column: 0, row: 9, action: "move" });
    const focusedOnly = colours();
    await view.user.pointer({ ...at, action: "move" });
    expect(colours()).toBe(focusedOnly);
  });
});
