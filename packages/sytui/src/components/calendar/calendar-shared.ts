import { createContext, useContext } from "react";
import type { CalendarDate, DateFormatter } from "@internationalized/date";
import { newDateFormatter } from "../shared/lazy-stately.ts";
import type { CalendarState } from "react-stately/useCalendarState";
import type { RangeCalendarState } from "react-stately/useRangeCalendarState";
import type { Direction } from "../shared/i18n.ts";

/** The state a calendar grid reads: a single-date calendar's or a range calendar's. */
export type AnyCalendarState = CalendarState | RangeCalendarState;

export type FirstDayOfWeek = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export type { RangeCalendarState };

/** What `CalendarGrid`, its header and its cells read from the calendar around them. */
export interface CalendarParts {
  readonly state: AnyCalendarState;
  readonly locale: string;
  readonly direction: Direction;
  readonly firstDayOfWeek: FirstDayOfWeek | undefined;
  /** The calendar's own `aria-label`; each grid appends the months it shows. */
  readonly label: string | undefined;
}

export const CalendarPartsContext = createContext<CalendarParts | null>(null);

export function useCalendarParts(part: string): CalendarParts {
  const parts = useContext(CalendarPartsContext);
  if (parts === null) {
    throw new Error(`${part} must be rendered inside a Calendar or RangeCalendar`);
  }
  return parts;
}

/** Whether `state` selects a range (it has an anchor date). */
export function isRangeState(state: AnyCalendarState): state is RangeCalendarState {
  return "anchorDate" in state;
}

/** The grid a `CalendarGridHeader`, `CalendarGridBody` and `CalendarCell` belong to. */
export interface GridParts {
  /** The first day of the month this grid shows. */
  readonly startDate: CalendarDate;
  readonly weekdayStyle: "narrow" | "short" | "long";
}

export const GridPartsContext = createContext<GridParts | null>(null);

export function useGridParts(part: string): GridParts {
  const grid = useContext(GridPartsContext);
  if (grid === null) throw new Error(`${part} must be rendered inside a CalendarGrid`);
  return grid;
}

const formatters = new Map<string, DateFormatter>();

/** A cached `DateFormatter`; the key is every input that changes its output. */
export function formatterFor(
  locale: string,
  options: Intl.DateTimeFormatOptions,
  timeZone: string,
): DateFormatter {
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = newDateFormatter(locale, { ...options, timeZone });
    formatters.set(key, formatter);
  }
  return formatter;
}

const numberFormatters = new Map<string, Intl.NumberFormat>();

/** The day number of `date` in the digits of `locale`. */
export function formatDay(locale: string, day: number): string {
  let formatter = numberFormatters.get(locale);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, { useGrouping: false });
    numberFormatters.set(locale, formatter);
  }
  return formatter.format(day);
}

/** `"short"` era text only for BC dates of the Gregorian calendar, where the year is ambiguous. */
function eraOf(date: CalendarDate): "short" | undefined {
  return date.calendar.identifier === "gregory" && date.era === "BC" ? "short" : undefined;
}

/** The text a calendar heading shows for the days between `start` and `end` ("June 2026", "June – July 2026"). */
export function visibleRangeDescription(
  start: CalendarDate,
  end: CalendarDate,
  locale: string,
  timeZone: string,
): string {
  const era = eraOf(start) ?? eraOf(end);
  const formatter = formatterFor(
    locale,
    {
      month: "long",
      year: "numeric",
      ...(era === undefined ? {} : { era }),
      calendar: start.calendar.identifier,
    },
    timeZone,
  );
  const from = start.toDate(timeZone);
  const to = end.toDate(timeZone);
  return start.month === end.month && start.year === end.year && start.era === end.era
    ? formatter.format(from)
    : formatter.formatRange(from, to);
}

/** The full date a cell is named by ("Wednesday, June 10, 2026"). */
export function describeDate(date: CalendarDate, locale: string, timeZone: string): string {
  const era = eraOf(date);
  return formatterFor(
    locale,
    {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      ...(era === undefined ? {} : { era }),
      calendar: date.calendar.identifier,
    },
    timeZone,
  ).format(date.toDate(timeZone));
}

/** `"true"` for a set flag and absent for an unset one: the `data-*` convention of `dataAttrs`. */
export function flag(on: boolean): "true" | undefined {
  return on ? "true" : undefined;
}
