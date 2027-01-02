import type { DirectHandle } from "../../react/index.ts";
import { createContext, useContext } from "react";
import type { CalendarDate, DateFormatter } from "@internationalized/date";
import { newDateFormatter } from "../shared/lazy-stately.ts";
import type { CalendarState } from "react-stately/useCalendarState";
import type { RangeCalendarState } from "react-stately/useRangeCalendarState";
import type { Direction } from "../shared/i18n.ts";

export type AnyCalendarState = CalendarState | RangeCalendarState;

export type FirstDayOfWeek = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export type { RangeCalendarState };

export interface CalendarParts {
  readonly state: AnyCalendarState;
  readonly locale: string;
  readonly direction: Direction;
  readonly firstDayOfWeek: FirstDayOfWeek | undefined;
  /** The calendar's own `aria-label`; each grid appends the months it shows. */
  readonly label: string | undefined;
  /** Moves the focus to a day. */
  readonly focusDay: (day: DirectHandle | null) => void;
  /** Starts following a pointer press on a day of a range, which may turn into a drag. */
  readonly beginDrag: (date: CalendarDate, target: DirectHandle) => void;
  /** Extends the dragged range to `date`; false when no drag is being followed. */
  readonly dragTo: (date: CalendarDate) => boolean;
}

export const CalendarPartsContext = createContext<CalendarParts | null>(null);

export function useCalendarParts(part: string): CalendarParts {
  const parts = useContext(CalendarPartsContext);
  if (parts === null) {
    throw new Error(`${part} must be rendered inside a Calendar or RangeCalendar`);
  }
  return parts;
}

export function isRangeState(state: AnyCalendarState): state is RangeCalendarState {
  return "anchorDate" in state;
}

export interface GridParts {
  /** The first day of the month this grid shows. */
  readonly startDate: CalendarDate;
  readonly weekdayStyle: "narrow" | "short" | "long";
}

/** True inside a picker's popover, where a calendar on cells takes one row per week. */
export const CompactCalendarContext = createContext(false);

export const GridPartsContext = createContext<GridParts | null>(null);

export function useGridParts(part: string): GridParts {
  const grid = useContext(GridPartsContext);
  if (grid === null) throw new Error(`${part} must be rendered inside a CalendarGrid`);
  return grid;
}

const formatters = new Map<string, DateFormatter>();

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

export function flag(on: boolean): "true" | undefined {
  return on ? "true" : undefined;
}
