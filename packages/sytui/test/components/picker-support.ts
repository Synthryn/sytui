import { createElement as h, type ReactElement } from "react";
import type { CalendarDate } from "@internationalized/date";
import { Button } from "../../src/components/button/button.ts";
import {
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  type CalendarCellRenderProps,
} from "../../src/components/calendar/index.ts";
import { DateInput, DateSegment } from "../../src/components/date-field/index.ts";
import { Heading } from "../../src/components/heading/heading.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import type { Mounted } from "./support.ts";

/** The focused segment or cell shows in brackets: `isFocused` is the host's focus, so this reads real focus. */
const mark = ({ text, isFocused }: { text: string; isFocused: boolean }): string =>
  isFocused ? `[${text}]` : text;

const markedCell = ({ isFocused, formattedDate }: CalendarCellRenderProps): string =>
  isFocused ? `[${formattedDate}]` : formattedDate;

/** A `DateInput` whose focused segment is in brackets. */
export const input = (slot?: string): ReactElement =>
  h(DateInput, {
    ...(slot === undefined ? {} : { slot }),
    children: (segment) => h(DateSegment, { segment, children: mark }),
  });

/** What a `Calendar` or `RangeCalendar` of a picker holds: paging buttons, a heading and a grid. */
export const calendarParts = (): ReactElement[] => [
  h(
    "view",
    { key: "header", className: "flex gap-4" },
    h(Button, { slot: "previous" }, "<"),
    h(Heading),
    h(Button, { slot: "next" }, ">"),
  ),
  h(
    CalendarGrid,
    { key: "grid" },
    h(CalendarGridHeader, { children: (day: string) => h(CalendarHeaderCell, null, day) }),
    h(CalendarGridBody, {
      children: (date: CalendarDate) => h(CalendarCell, { date, children: markedCell }),
    }),
  ),
];

export const inLocale = (locale: string, element: ReactElement): ReactElement =>
  h(I18nProvider, { locale }, element);

/** The lines of the frame with the whitespace trimmed (and narrow no-break spaces plain). */
export const lines = (view: Mounted): string[] =>
  view
    .frame()
    .split("\n")
    .map((line) => line.replaceAll("│", " ").trim().replaceAll("\u202f", " "));

/** The picker's input: the first line with a year in it, without the `v` popup button on its row. */
export const firstLine = (view: Mounted): string =>
  (lines(view).find((line) => /\d{4}/u.test(line)) ?? "").replace(/\s+v$/u, "");

/** The day number the host focus is on in the open calendar, read from the bracketed cell. */
export const focusedDay = (view: Mounted): string | null =>
  /\[(\d+)\]/u.exec(view.frame())?.[1] ?? null;

/** The accessibility nodes of a role. */
export const nodesOf = (view: Mounted, role: string) =>
  view.accessibility().nodes.filter((node) => node.role === role);

/** The names of the gridcells the accessibility tree publishes as selected. */
export const selectedNames = (view: Mounted): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === "gridcell" && node.state.selected)
    .map((node) => node.name);

/** Presses the cell of the first character of `text` on screen. */
export async function pressText(view: Mounted, text: string): Promise<void> {
  const rows = view.frame().split("\n");
  const row = rows.findIndex((line) => line.includes(text));
  await view.user.pointer({ row, column: rows[row]?.indexOf(text) ?? -1 });
}
