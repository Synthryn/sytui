import { createElement, useContext, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "@sytui/react";
import { CalendarDate, DateFormatter } from "@internationalized/date";
import type {
  DateSegment as DateSegmentData,
  DateSegmentType,
} from "react-stately/useDateFieldState";
import type { KeyboardEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { formatterFor } from "../calendar/calendar-shared.ts";
import { DateInputFocusContext, useDateFieldStateOf } from "./date-field-shared.ts";
import { dateString } from "./date-strings.ts";

export interface DateSegmentRenderProps extends RenderValues {
  /** What the segment stands for: `"month"`, `"day"`, `"hour"`, `"literal"`... */
  type: DateSegmentType;
  /** The text the segment shows: the value, or the placeholder while it is unfilled. */
  text: string;
  /** The segment has no value yet. */
  isPlaceholder: boolean;
  isHovered: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
  isInvalid: boolean;
}

export interface DateSegmentProps extends RenderProps<DateSegmentRenderProps> {
  /** One of the segments `DateInput` passes to its `children`. */
  segment: DateSegmentData;
  ref?: Ref<DirectHandle>;
}

export const DATE_SEGMENT_CLASS_NAME =
  "text-foreground data-[placeholder]:text-muted-foreground data-[focused]:bg-ring data-[focused]:text-primary-foreground data-[invalid]:text-destructive data-[disabled]:text-muted-foreground";

/** The segments that hold a number; the others hold text (an era, AM/PM). */
const NUMERIC: ReadonlySet<DateSegmentType> = new Set([
  "year",
  "month",
  "day",
  "hour",
  "minute",
  "second",
]);

const digitTables = new Map<string, ReadonlyMap<string, number>>();

/** The digits of `locale` (`"٣"` -> 3); ASCII digits always count. */
function digitsOf(locale: string): ReadonlyMap<string, number> {
  let table = digitTables.get(locale);
  if (table === undefined) {
    const format = new Intl.NumberFormat(locale, { useGrouping: false });
    table = new Map(Array.from({ length: 10 }, (_, digit) => [format.format(digit), digit]));
    digitTables.set(locale, table);
  }
  return table;
}

/** `text` with its locale digits as ASCII, or `null` when any character is not a digit. */
function asciiDigits(locale: string, text: string): string | null {
  const table = digitsOf(locale);
  let out = "";
  for (const char of text) {
    const digit = /^[0-9]$/u.test(char) ? Number(char) : table.get(char);
    if (digit === undefined) return null;
    out += String(digit);
  }
  return out;
}

/** The AM and PM words of `locale`, for typing "a" or "p". */
function dayPeriods(locale: string, timeZone: string): { am: string; pm: string } {
  const format = new DateFormatter(locale, { hour: "numeric", hour12: true, timeZone });
  const word = (hour: number): string =>
    format.formatToParts(new Date(Date.UTC(2026, 0, 1, hour))).find((p) => p.type === "dayPeriod")
      ?.value ?? "";
  return { am: word(0), pm: word(12) };
}

/** The first characters every candidate shares: typing them does not tell the candidates apart. */
function commonPrefixLength(words: readonly string[]): number {
  const [first = "", ...rest] = words;
  let length = 0;
  while (
    length < first.length &&
    rest.every((word) => word.toLowerCase()[length] === first.toLowerCase()[length])
  )
    length += 1;
  return length;
}

/** What a screen reader says for the segment: the month by name, the hour as a time, "Empty" while unfilled. */
function spokenValue(
  segment: DateSegmentData,
  date: Date,
  locale: string,
  formatter: DateFormatter,
): string {
  if (segment.isPlaceholder) return dateString(locale, "empty");
  const { timeZone, calendar, hour12 } = formatter.resolvedOptions();
  if (segment.type === "month") {
    const name = formatterFor(locale, { month: "long", calendar }, timeZone).format(date);
    return name === segment.text ? name : `${segment.text} – ${name}`;
  }
  if (segment.type === "hour")
    return formatterFor(locale, { hour: "numeric", hour12, calendar }, timeZone).format(date);
  return segment.text;
}

/**
 * One part of a date or time: a spinbutton for the editable ones, plain text for a separator.
 * Digits fill the segment and move on to the next one when no further digit could be typed; the
 * arrow keys step it, Page keys step it by more, Home and End jump to its ends, and Backspace
 * removes the last digit. Left and Right move between segments. An AM/PM or era segment takes the
 * first letter of the word it wants.
 */
// eslint-disable-next-line max-lines-per-function -- one handler set shares the segment closure
export function DateSegment(props: DateSegmentProps): ReactElement {
  const { segment } = props;
  const state = useDateFieldStateOf("DateSegment");
  const focus = useContext(DateInputFocusContext);
  const { locale, direction } = useLocale();
  const entered = useRef("");
  const isDisabled = state.isDisabled;
  const isReadOnly = state.isReadOnly || !segment.isEditable;
  const { type } = segment;
  const timeZone = state.dateFormatter.resolvedOptions().timeZone;

  const clearEntered = (): void => {
    entered.current = "";
  };
  const edit = (run: () => void): void => {
    clearEntered();
    run();
  };

  const onNumber = (digit: string): void => {
    const resolved = state.dateFormatter.resolvedOptions();
    const typed = entered.current + digit;
    let numberValue = Number(typed);
    let segmentValue = numberValue;
    let allowsZero = segment.minValue === 0;
    if (type === "hour" && resolved.hour12 === true) {
      if (resolved.hourCycle === "h11" && numberValue > 11) segmentValue = Number(digit);
      else if (resolved.hourCycle === "h12") {
        allowsZero = false;
        if (numberValue > 12) segmentValue = Number(digit);
      }
      // A PM hour read as 1x is a 24-hour value of the field.
      if ((segment.value ?? 0) >= 12 && numberValue > 1) numberValue += 12;
    } else if (segment.maxValue !== undefined && numberValue > segment.maxValue) {
      segmentValue = Number(digit);
    }
    const shouldSet = segmentValue !== 0 || allowsZero;
    if (shouldSet) state.setSegment(type, segmentValue);
    const max = segment.maxValue ?? 0;
    if (Number(`${numberValue}0`) > max || typed.length >= String(max).length) {
      clearEntered();
      if (shouldSet) focus?.focusNext();
    } else entered.current = typed;
  };

  const onText = (letter: string): void => {
    const lower = letter.toLowerCase();
    if (type === "dayPeriod") {
      const { am, pm } = dayPeriods(locale, timeZone);
      const prefix = commonPrefixLength([am, pm]);
      const next = (word: string): string => word.toLowerCase().slice(prefix, prefix + 1);
      if (next(am) === lower) state.setSegment("dayPeriod", 0);
      else if (next(pm) === lower) state.setSegment("dayPeriod", 12);
      else return;
      focus?.focusNext();
    } else if (type === "era") {
      const format = formatterFor(
        locale,
        { year: "numeric", era: "narrow", calendar: state.calendar.identifier },
        "UTC",
      );
      const eras = state.calendar.getEras().map((era) => ({
        era,
        text:
          format
            .formatToParts(new CalendarDate(state.calendar, era, 1, 1, 1).toDate("UTC"))
            .find((part) => part.type === "era")?.value ?? "",
      }));
      const prefix = commonPrefixLength(eras.map((entry) => entry.text));
      const match = eras.find((entry) => entry.text.slice(prefix).toLowerCase().startsWith(lower));
      if (match === undefined) return;
      state.setSegment("era", match.era);
      focus?.focusNext();
    }
  };

  const onBackspace = (): void => {
    if (type === "dayPeriod" || type === "era") {
      state.clearSegment(type);
      return;
    }
    const digits = asciiDigits(locale, segment.text);
    if (digits === null) return;
    const rest = digits.slice(0, -1);
    if (rest.length === 0 || Number(rest) === 0) {
      state.clearSegment(type);
      clearEntered();
    } else {
      state.setSegment(type, Number(rest));
      entered.current = rest;
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const plain = !event.modifiers.some((modifier) =>
      ["ctrl", "alt", "meta", "super"].includes(modifier),
    );
    const canEdit = plain && !isReadOnly && !isDisabled;
    const handled = (run: () => void): void => {
      event.preventDefault();
      run();
    };
    const { key } = event;
    const text = event.text;
    if (plain && (key === "ArrowLeft" || key === "ArrowRight")) {
      const forward = (key === "ArrowRight") !== (direction === "rtl");
      handled(() => {
        clearEntered();
        if (forward) focus?.focusNext();
        else focus?.focusPrevious();
      });
    } else if (canEdit && key === "ArrowUp") handled(() => edit(() => state.increment(type)));
    else if (canEdit && key === "ArrowDown") handled(() => edit(() => state.decrement(type)));
    else if (canEdit && key === "PageUp") handled(() => edit(() => state.incrementPage(type)));
    else if (canEdit && key === "PageDown") handled(() => edit(() => state.decrementPage(type)));
    else if (canEdit && key === "Home" && segment.minValue !== undefined)
      handled(() => edit(() => state.setSegment(type, segment.minValue ?? 0)));
    else if (canEdit && key === "End" && segment.maxValue !== undefined)
      handled(() => edit(() => state.setSegment(type, segment.maxValue ?? 0)));
    else if (canEdit && (key === "Backspace" || key === "Delete")) handled(onBackspace);
    else if (canEdit && text !== null && Array.from(text).length === 1) {
      const digits = NUMERIC.has(type) ? asciiDigits(locale, text) : null;
      if (digits !== null) handled(() => onNumber(digits));
      else if (!NUMERIC.has(type)) handled(() => onText(text));
      else event.continuePropagation();
    } else event.continuePropagation();
  };

  const { hoverProps, isHovered } = useHover({ isDisabled });
  const { focusableProps, ref, isFocused, isFocusVisible } = useFocusable({
    isDisabled: isDisabled || !segment.isEditable,
    onKeyDown,
    onBlur: clearEntered,
    ref: props.ref,
  });

  const values: DateSegmentRenderProps = {
    type,
    text: segment.text,
    isPlaceholder: segment.isPlaceholder,
    isHovered,
    isFocused,
    isFocusVisible,
    isDisabled,
    isReadOnly,
    isInvalid: state.isInvalid,
  };
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: DATE_SEGMENT_CLASS_NAME,
    defaultChildren: segment.text,
  });
  const valueText = spokenValue(segment, state.dateValue, locale, state.dateFormatter);
  if (!segment.isEditable) {
    return createElement(
      "view",
      toIntrinsicProps({ ...resolved, "data-type": type, "aria-hidden": true, ref: props.ref }),
    );
  }
  return createElement(
    "view",
    toIntrinsicProps({
      ...resolved,
      "data-type": type,
      "data-placeholder": segment.isPlaceholder,
      ...hoverProps,
      ...focusableProps,
      role: "spinbutton",
      "aria-label": dateString(locale, type),
      "aria-valuetext": valueText,
      ...(segment.isPlaceholder || segment.value === null || segment.value === undefined
        ? {}
        : { "aria-valuenow": segment.value }),
      ...(segment.minValue === undefined ? {} : { "aria-valuemin": segment.minValue }),
      ...(segment.maxValue === undefined ? {} : { "aria-valuemax": segment.maxValue }),
      ...(isReadOnly ? { "aria-readonly": true } : {}),
      ...(state.isInvalid ? { "aria-invalid": true } : {}),
      ref,
    }),
  );
}
