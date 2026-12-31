import { CalendarDate, getDayOfWeek } from "@internationalized/date";
import type { DateValue } from "react-stately/useCalendarState";
import type { ComponentDoc } from "../shared/doc.ts";
import {
  Button,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  Heading,
  Icon,
  RangeCalendar,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <RangeCalendar
    aria-label="Stay"
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
    className="flex flex-col gap-[8px] w-fit"
  >
    <div className="flex items-center">
      <Button slot="previous">
        <Icon name="chevron-left" />
      </Button>
      <div className="flex flex-1 justify-center">
        <Heading className="font-bold" />
      </div>
      <Button slot="next">
        <Icon name="chevron-right" />
      </Button>
    </div>
    <CalendarGrid>
      <CalendarGridHeader>
        {(day: string) => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
      </CalendarGridHeader>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </RangeCalendar>
);
// #endregion

const weekends = (date: DateValue): boolean => {
  const day = getDayOfWeek(date, "en-US");
  return day === 0 || day === 6;
};

const body = (
  <CalendarGrid>
    <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
  </CalendarGrid>
);

// #region variant: Unavailable dates and a range limit
const UnavailableDatesAndARangeLimit = () => (
  <RangeCalendar
    aria-label="Delivery"
    defaultValue={{
      start: new CalendarDate(2026, 6, 12),
      end: new CalendarDate(2026, 6, 16),
    }}
    minValue={new CalendarDate(2026, 6, 3)}
    maxValue={new CalendarDate(2026, 6, 24)}
    isDateUnavailable={weekends}
  >
    <Heading />
    {body}
  </RangeCalendar>
);
// #endregion

// #region variant: Today
const TodayExample = () => (
  <RangeCalendar aria-label="Today">
    <Heading />
    {body}
  </RangeCalendar>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <RangeCalendar
    aria-label="Locked"
    isDisabled
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
  >
    {body}
  </RangeCalendar>
);
// #endregion

const doc: ComponentDoc = {
  name: "RangeCalendar",
  slug: "range-calendar",
  group: "Date and time",
  description:
    "A calendar that selects a span of dates: the first press anchors the range and the second ends it, with the days in between shown while the focus or the pointer moves. It is built from the same parts as Calendar.",
  Demo,
  given: {
    weekends: `const weekends = (date: DateValue): boolean => {
  const day = getDayOfWeek(date, "en-US");
  return day === 0 || day === 6;
};`,
    body: `const body = (
  <CalendarGrid>
    <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
  </CalendarGrid>
);`,
  },
  variants: [
    {
      title: "Unavailable dates and a range limit",
      Demo: UnavailableDatesAndARangeLimit,
      source: `const UnavailableDatesAndARangeLimit = () => (
  <RangeCalendar
    aria-label="Delivery"
    defaultValue={{
      start: new CalendarDate(2026, 6, 12),
      end: new CalendarDate(2026, 6, 16),
    }}
    minValue={new CalendarDate(2026, 6, 3)}
    maxValue={new CalendarDate(2026, 6, 24)}
    isDateUnavailable={weekends}
  >
    <Heading />
    {body}
  </RangeCalendar>
);`,
    },
    {
      title: "Today",
      Demo: TodayExample,
      source: `const TodayExample = () => (
  <RangeCalendar aria-label="Today">
    <Heading />
    {body}
  </RangeCalendar>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <RangeCalendar
    aria-label="Locked"
    isDisabled
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
  >
    {body}
  </RangeCalendar>
);`,
    },
  ],
  props: [
    {
      name: "value",
      type: "{ start: DateValue; end: DateValue } | null",
      description: "The selected range (controlled).",
    },
    {
      name: "defaultValue",
      type: "{ start: DateValue; end: DateValue } | null",
      description: "The initial selected range (uncontrolled).",
    },
    {
      name: "onChange",
      type: "(value: { start: DateValue; end: DateValue }) => void",
      description: "Called with the range the user completes, of the same type as the value.",
    },
    { name: "minValue", type: "DateValue", description: "The earliest date that can be selected." },
    { name: "maxValue", type: "DateValue", description: "The latest date that can be selected." },
    {
      name: "isDateUnavailable",
      type: "(date: DateValue) => boolean",
      description: "Marks a date unavailable: it can be focused but not selected.",
    },
    {
      name: "allowsNonContiguousRanges",
      type: "boolean",
      default: "false",
      description: "Lets a range span unavailable dates; without it the range stops before one.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every cell and both buttons.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Shows the selection but refuses changes.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      description:
        "Marks the selection invalid; a range with an unavailable or out-of-limit date is invalid by itself.",
    },
    {
      name: "autoFocus",
      type: "boolean",
      default: "false",
      description: "Focuses the focused date when the calendar mounts.",
    },
    {
      name: "focusedValue",
      type: "DateValue",
      description: "The date that holds the focus (controlled).",
    },
    {
      name: "defaultFocusedValue",
      type: "DateValue",
      description: "The date focused first; defaults to the start of the selection, then today.",
    },
    {
      name: "onFocusChange",
      type: "(date: CalendarDate) => void",
      description: "Called when the focused date changes.",
    },
    {
      name: "visibleDuration",
      type: "DateDuration",
      default: "{ months: 1 }",
      description: "How much shows at once; a second month needs a CalendarGrid with offset.",
    },
    {
      name: "pageBehavior",
      type: '"single" | "visible"',
      default: '"visible"',
      description: "Whether paging moves by the whole visible duration or by one month.",
    },
    {
      name: "firstDayOfWeek",
      type: '"sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat"',
      description: "The day that starts the week; defaults to the locale's.",
    },
    {
      name: "selectionAlignment",
      type: '"start" | "center" | "end"',
      default: '"center"',
      description: "Where the selection sits among the visible months when the calendar mounts.",
    },
    { name: "aria-label", type: "string", description: "Names the calendar." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming it." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the calendar.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of RangeCalendarContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "weeksInMonth",
      type: "number",
      description: "Draws every month with this many weeks, so the grid keeps one height.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex-col"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description:
        "Buttons in the previous and next slots, a Heading and one CalendarGrid per visible month.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The calendar's host element." },
  ],
  renderProps: [
    { name: "isDisabled", type: "boolean", description: "The calendar is disabled." },
    { name: "isInvalid", type: "boolean", description: "The selection is invalid." },
  ],
  dataAttributes: [
    { name: "data-disabled", description: "Present on the calendar while disabled." },
    {
      name: "data-selected",
      description: "On a CalendarCell: the date is inside the selected range.",
    },
    {
      name: "data-chosen",
      description:
        "On a CalendarCell: selected and drawn in the fill of a choice; the days inside a range take the band's fill instead.",
    },
    {
      name: "data-selection-start",
      description: "On a CalendarCell: the date starts the selected range.",
    },
    {
      name: "data-selection-end",
      description: "On a CalendarCell: the date ends the selected range.",
    },
    {
      name: "data-band-start",
      description:
        "On a CalendarCell: the first day of a range of several days (its right edge is square).",
    },
    {
      name: "data-band-middle",
      description:
        "On a CalendarCell: a day strictly inside the range (square, tinted as one band).",
    },
    {
      name: "data-band-end",
      description:
        "On a CalendarCell: the last day of a range of several days (its left edge is square).",
    },
    { name: "data-today", description: "On a CalendarCell: the date is today." },
    {
      name: "data-outside-month",
      description: "On a CalendarCell: the date belongs to the previous or next month.",
    },
    {
      name: "data-unavailable",
      description: "On a CalendarCell: isDateUnavailable marks the date.",
    },
    { name: "data-focused", description: "On a CalendarCell: the cell holds focus." },
    { name: "data-focus-visible", description: "On a CalendarCell: focus came from the keyboard." },
  ],
  keys: [
    { key: "Tab", action: "Enters the grid on the focused date and leaves it from there." },
    {
      key: "ArrowLeft / ArrowRight",
      action: "Moves focus one day (reversed in right-to-left locales).",
    },
    { key: "ArrowUp / ArrowDown", action: "Moves focus one week." },
    { key: "PageUp / PageDown", action: "Moves focus one month." },
    { key: "Shift+PageUp / Shift+PageDown", action: "Moves focus one year." },
    { key: "Home / End", action: "Moves focus to the first or last day of the week." },
    { key: "Enter / Space", action: "Anchors the range on the focused date, then ends it there." },
    { key: "Escape", action: "Drops the anchor and keeps the previous range." },
  ],
  a11y: {
    role: "group",
    name: "aria-label or aria-labelledby",
    states: ["disabled"],
    notes: [
      "The grid is a grid named by the label and the visible months; its weeks are rows, the weekday names columnheaders and the days gridcells named by the full date.",
      "A gridcell publishes selected and disabled; every date of the range is selected and an unavailable date is disabled but focusable.",
      "The Buttons in the previous and next slots are named Previous and Next, in the language of the locale.",
    ],
  },
  source: `const Demo = () => (
  <RangeCalendar
    aria-label="Stay"
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
    className="flex flex-col gap-[8px] w-fit"
  >
    <div className="flex items-center">
      <Button slot="previous">
        <Icon name="chevron-left" />
      </Button>
      <div className="flex flex-1 justify-center">
        <Heading className="font-bold" />
      </div>
      <Button slot="next">
        <Icon name="chevron-right" />
      </Button>
    </div>
    <CalendarGrid>
      <CalendarGridHeader>
        {(day: string) => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
      </CalendarGridHeader>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </RangeCalendar>
);`,
};

export default doc;
