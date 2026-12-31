import { CalendarDate, getDayOfWeek } from "@internationalized/date";
import type { DateValue } from "react-stately/useCalendarState";
import type { ComponentDoc } from "../shared/doc.ts";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  Heading,
  Icon,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Calendar
    aria-label="Appointment"
    defaultValue={new CalendarDate(2026, 6, 10)}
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
  </Calendar>
);
// #endregion

const weekends = (date: DateValue): boolean => {
  const day = getDayOfWeek(date, "en-US");
  return day === 0 || day === 6;
};

// #region variant: Unavailable dates, a range limit and an invalid selection
const UnavailableDatesARangeLimitAndAnInvalidSelection = () => (
  <Calendar
    aria-label="Delivery"
    defaultValue={new CalendarDate(2026, 6, 13)}
    minValue={new CalendarDate(2026, 6, 3)}
    maxValue={new CalendarDate(2026, 6, 24)}
    isDateUnavailable={weekends}
  >
    <Heading />
    <CalendarGrid>
      <CalendarGridHeader>
        {(day: string) => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
      </CalendarGridHeader>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);
// #endregion

// #region variant: Today
const TodayExample = () => (
  <Calendar aria-label="Today">
    <Heading />
    <CalendarGrid>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <Calendar aria-label="Locked" isDisabled defaultValue={new CalendarDate(2026, 6, 10)}>
    <CalendarGrid>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);
// #endregion

const doc: ComponentDoc = {
  name: "Calendar",
  stage: "center",
  slug: "calendar",
  group: "Date and time",
  description:
    "A month of days to pick one from, with previous and next buttons, a heading and a grid of cells. Dates, weekday names and the first day of the week follow the locale and its calendar system.",
  Demo,
  given: {
    weekends: `const weekends = (date: DateValue): boolean => {
  const day = getDayOfWeek(date, "en-US");
  return day === 0 || day === 6;
};`,
  },
  variants: [
    {
      title: "Unavailable dates, a range limit and an invalid selection",
      Demo: UnavailableDatesARangeLimitAndAnInvalidSelection,
      source: `const UnavailableDatesARangeLimitAndAnInvalidSelection = () => (
  <Calendar
    aria-label="Delivery"
    defaultValue={new CalendarDate(2026, 6, 13)}
    minValue={new CalendarDate(2026, 6, 3)}
    maxValue={new CalendarDate(2026, 6, 24)}
    isDateUnavailable={weekends}
  >
    <Heading />
    <CalendarGrid>
      <CalendarGridHeader>
        {(day: string) => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
      </CalendarGridHeader>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);`,
    },
    {
      title: "Today",
      Demo: TodayExample,
      source: `const TodayExample = () => (
  <Calendar aria-label="Today">
    <Heading />
    <CalendarGrid>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <Calendar aria-label="Locked" isDisabled defaultValue={new CalendarDate(2026, 6, 10)}>
    <CalendarGrid>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);`,
    },
  ],
  props: [
    { name: "value", type: "DateValue | null", description: "The selected date (controlled)." },
    {
      name: "defaultValue",
      type: "DateValue | null",
      description: "The initial selected date (uncontrolled).",
    },
    {
      name: "onChange",
      type: "(value: DateValue) => void",
      description: "Called with the date the user selects, of the same type as the value.",
    },
    { name: "minValue", type: "DateValue", description: "The earliest date that can be selected." },
    { name: "maxValue", type: "DateValue", description: "The latest date that can be selected." },
    {
      name: "isDateUnavailable",
      type: "(date: DateValue) => boolean",
      description: "Marks a date unavailable: it can be focused but not selected.",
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
      description: "Marks the selection invalid. An unavailable or out-of-range value already is.",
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
      description: "The date focused first; defaults to the selection, then today.",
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
      description: "Names the slot of CalendarContext to read.",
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
      name: "data-invalid",
      description: "Present on the calendar while its selection is invalid.",
    },
    { name: "data-selected", description: "On a CalendarCell: the date is selected." },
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
    { key: "Enter / Space", action: "Selects the focused date." },
  ],
  a11y: {
    role: "group",
    name: "aria-label or aria-labelledby",
    states: ["disabled"],
    notes: [
      "The grid is a grid named by the label and the visible months; its weeks are rows, the weekday names columnheaders and the days gridcells named by the full date.",
      "A gridcell publishes selected and disabled; an unavailable date is disabled but focusable.",
      "The Buttons in the previous and next slots are named Previous and Next.",
    ],
  },
  source: `const Demo = () => (
  <Calendar
    aria-label="Appointment"
    defaultValue={new CalendarDate(2026, 6, 10)}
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
  </Calendar>
);`,
};

export default doc;
