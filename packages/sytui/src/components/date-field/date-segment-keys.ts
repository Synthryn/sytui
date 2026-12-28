import { newCalendarDate, newDateFormatter } from "../shared/lazy-stately.ts";
import type {
  DateFieldState,
  DateSegment as DateSegmentData,
  DateSegmentType,
} from "react-stately/useDateFieldState";
import type { KeyboardEvent } from "../shared/events.ts";
import type { FocusManager } from "../shared/focus-scope.ts";
import { formatterFor } from "../calendar/calendar-shared.ts";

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
function dayPeriods(locale: string): { am: string; pm: string } {
  // UTC: the hours 0 and 12 must stay AM and PM, whatever zone the field is in.
  const format = newDateFormatter(locale, { hour: "numeric", hour12: true, timeZone: "UTC" });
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

/** What one `DateSegment` hands its key handling: the segment, the field and the digits typed so far. */
export interface SegmentEditing {
  /** Focuses the part drawn right or left of this one; false when there is none. */
  moveBeside(right: boolean): boolean;
  segment: DateSegmentData;
  state: DateFieldState;
  /** Moves between the segments of the input; `null` outside a `DateInput`. */
  focus: FocusManager | null;
  locale: string;
  direction: "ltr" | "rtl";
  /** The digits typed into the segment since it was last stepped, moved from or left. */
  entered: { current: string };
  isReadOnly: boolean;
  isDisabled: boolean;
}

export const clearEntered = (editing: SegmentEditing): void => {
  editing.entered.current = "";
};

function typeDigit(editing: SegmentEditing, digit: string): void {
  const { segment, state, focus, entered } = editing;
  const { type } = segment;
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
    clearEntered(editing);
    if (shouldSet) focus?.focusNext();
  } else entered.current = typed;
}

/** A letter in an AM/PM or era segment: the first letter of the word it wants picks it. */
function typeLetter(editing: SegmentEditing, letter: string): void {
  const { segment, state, focus, locale } = editing;
  const lower = letter.toLowerCase();
  if (segment.type === "dayPeriod") {
    const { am, pm } = dayPeriods(locale);
    const prefix = commonPrefixLength([am, pm]);
    const next = (word: string): string => word.toLowerCase().slice(prefix, prefix + 1);
    if (next(am) === lower) state.setSegment("dayPeriod", 0);
    else if (next(pm) === lower) state.setSegment("dayPeriod", 1);
    else return;
    focus?.focusNext();
  } else if (segment.type === "era") {
    const format = formatterFor(
      locale,
      { year: "numeric", era: "narrow", calendar: state.calendar.identifier },
      "UTC",
    );
    const eras = state.calendar.getEras().map((era) => ({
      era,
      text:
        format
          .formatToParts(newCalendarDate(state.calendar, era, 1, 1, 1).toDate("UTC"))
          .find((part) => part.type === "era")?.value ?? "",
    }));
    const prefix = commonPrefixLength(eras.map((entry) => entry.text));
    const match = eras.find((entry) => entry.text.slice(prefix).toLowerCase().startsWith(lower));
    if (match === undefined) return;
    state.setSegment("era", match.era);
    focus?.focusNext();
  }
}

function backspace(editing: SegmentEditing): void {
  const { segment, state, locale, entered } = editing;
  const { type } = segment;
  if (type === "dayPeriod" || type === "era") {
    state.clearSegment(type);
    return;
  }
  const digits = asciiDigits(locale, segment.text);
  if (digits === null) return;
  const rest = digits.slice(0, -1);
  if (rest.length === 0 || Number(rest) === 0) {
    state.clearSegment(type);
    clearEntered(editing);
  } else {
    state.setSegment(type, Number(rest));
    entered.current = rest;
  }
}

function step(editing: SegmentEditing, run: () => void): void {
  clearEntered(editing);
  run();
}

/**
 * `onKeyDown` of a segment. Left and Right move between segments (reversed in a right-to-left
 * locale); the rest edits and only runs on an editable segment of a field that is neither
 * disabled nor read only. A key it does not use keeps travelling to the ancestors.
 */
export function handleSegmentKey(editing: SegmentEditing, event: KeyboardEvent): void {
  const { segment, state, focus, direction } = editing;
  const { type } = segment;
  const plain = !event.modifiers.some((modifier) =>
    ["ctrl", "alt", "meta", "super"].includes(modifier),
  );
  const canEdit = plain && !editing.isReadOnly && !editing.isDisabled;
  const { key, text } = event;
  const handled = (run: () => void): void => {
    event.preventDefault();
    run();
  };
  if (plain && (key === "ArrowLeft" || key === "ArrowRight")) {
    const forward = (key === "ArrowRight") !== (direction === "rtl");
    handled(() => {
      clearEntered(editing);
      // A mirrored row holds left-to-right runs, so the screen, not the tree, says what is beside.
      if (direction === "rtl" && editing.moveBeside(key === "ArrowRight")) return;
      if (forward) focus?.focusNext();
      else focus?.focusPrevious();
    });
  } else if (canEdit && key === "ArrowUp")
    handled(() => step(editing, () => state.increment(type)));
  else if (canEdit && key === "ArrowDown")
    handled(() => step(editing, () => state.decrement(type)));
  else if (canEdit && key === "PageUp")
    handled(() => step(editing, () => state.incrementPage(type)));
  else if (canEdit && key === "PageDown")
    handled(() => step(editing, () => state.decrementPage(type)));
  else if (canEdit && key === "Home" && segment.minValue !== undefined)
    handled(() => step(editing, () => state.decrementToMin(type)));
  else if (canEdit && key === "End" && segment.maxValue !== undefined)
    handled(() => step(editing, () => state.incrementToMax(type)));
  else if (canEdit && (key === "Backspace" || key === "Delete")) handled(() => backspace(editing));
  else if (canEdit && text !== null && Array.from(text).length === 1) {
    const digits = NUMERIC.has(type) ? asciiDigits(editing.locale, text) : null;
    if (digits !== null) handled(() => typeDigit(editing, digits));
    else if (!NUMERIC.has(type)) handled(() => typeLetter(editing, text));
    else event.continuePropagation();
  } else event.continuePropagation();
}
