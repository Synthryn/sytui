import { CalendarDate } from "@internationalized/date";
import type { ComponentDoc } from "../shared/doc.ts";
import {
  Button,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  DateInput,
  DateRangePicker,
  Dialog,
  FieldError,
  Group,
  Heading,
  Icon,
  Label,
  Popover,
  RangeCalendar,
  Text,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DateRangePicker
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
  >
    <Label>Stay</Label>
    <Group>
      <DateInput slot="start" />
      <span>–</span>
      <DateInput slot="end" />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <Text slot="description">Pick the first and the last night</Text>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar className="flex flex-col gap-[8px] w-fit">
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
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </Dialog>
    </Popover>
  </DateRangePicker>
);
// #endregion

// #region variant: Invalid and disabled
const InvalidAndDisabled = () => (
  <DateRangePicker
    aria-label="Stay"
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
    isInvalid
    isDisabled
  >
    <Group>
      <DateInput slot="start" />
      <span>–</span>
      <DateInput slot="end" />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </Dialog>
    </Popover>
  </DateRangePicker>
);
// #endregion

// #region variant: Read only and required
const ReadOnlyAndRequired = () => (
  <DateRangePicker
    aria-label="Stay"
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
    isReadOnly
    isRequired
  >
    <Group>
      <DateInput slot="start" />
      <span>–</span>
      <DateInput slot="end" />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </Dialog>
    </Popover>
  </DateRangePicker>
);
// #endregion

const doc: ComponentDoc = {
  name: "DateRangePicker",
  slug: "date-range-picker",
  group: "Date and time",
  description:
    "A span of dates typed in a start and an end input or chosen from a range calendar popover. The button, Alt+ArrowDown and Alt+ArrowUp open it, the second date chosen commits the range and closes it.",
  Demo,
  variants: [
    {
      title: "Invalid and disabled",
      Demo: InvalidAndDisabled,
      source: `const InvalidAndDisabled = () => (
  <DateRangePicker
    aria-label="Stay"
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
    isInvalid
    isDisabled
  >
    <Group>
      <DateInput slot="start" />
      <span>–</span>
      <DateInput slot="end" />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </Dialog>
    </Popover>
  </DateRangePicker>
);`,
    },
    {
      title: "Read only and required",
      Demo: ReadOnlyAndRequired,
      source: `const ReadOnlyAndRequired = () => (
  <DateRangePicker
    aria-label="Stay"
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
    isReadOnly
    isRequired
  >
    <Group>
      <DateInput slot="start" />
      <span>–</span>
      <DateInput slot="end" />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </Dialog>
    </Popover>
  </DateRangePicker>
);`,
    },
  ],
  props: [
    { name: "value", type: "{ start, end } | null", description: "The range (controlled)." },
    { name: "defaultValue", type: "{ start, end } | null", description: "The initial range." },
    {
      name: "onChange",
      type: "(value: { start, end } | null) => void",
      description: "Called once both dates are set.",
    },
    { name: "minValue", type: "DateValue", description: "The earliest valid date." },
    { name: "maxValue", type: "DateValue", description: "The latest valid date." },
    {
      name: "isDateUnavailable",
      type: "(date: DateValue, anchor: CalendarDate | null) => boolean",
      description: "Marks dates that cannot be chosen.",
    },
    {
      name: "allowsNonContiguousRanges",
      type: "boolean",
      description: "Lets a range contain unavailable dates.",
    },
    {
      name: "granularity",
      type: '"day" | "hour" | "minute" | "second"',
      description: "The smallest unit shown.",
    },
    { name: "isOpen", type: "boolean", description: "Whether the popover is open (controlled)." },
    { name: "defaultOpen", type: "boolean", description: "Whether the popover starts open." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when the popover opens or closes.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Blocks all input." },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the segments focusable but not editable, and the calendar closed.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description:
        "Marks the picker required. With native validation, an empty value blocks a Form submit.",
    },
    { name: "isInvalid", type: "boolean", description: "Forces the invalid state." },
    {
      name: "validate",
      type: "(value: { start, end }) => string | string[] | true | null | undefined",
      description: "Returns an error message for a range that is not acceptable.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native" (or the Form\'s)',
      description: '"native" holds an error back until the user commits; "aria" shows it live.',
    },
    {
      name: "startName",
      type: "string",
      description:
        "The key of the start date (ISO text) in the Form's data and of its server errors.",
    },
    {
      name: "endName",
      type: "string",
      description:
        "The key of the end date (ISO text) in the Form's data and of its server errors.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the first segment on mount." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of DateRangePickerContext.",
    },
    { name: "id", type: "string", description: "Element id." },
    { name: "aria-label", type: "string", description: "Names the group." },
    {
      name: "placeholderValue",
      type: "DateValue",
      description:
        "The date that shapes the placeholder segments and the month the calendar opens on.",
    },
    {
      name: "hourCycle",
      type: "12 | 24",
      description: "The clock of the time segments. Default: the locale's.",
    },
    {
      name: "hideTimeZone",
      type: "boolean",
      description: "Leaves the time zone name out of a zoned value.",
    },
    {
      name: "shouldForceLeadingZeros",
      type: "boolean",
      description: "Writes a leading zero before one-digit months, days and hours.",
    },
    {
      name: "pageBehavior",
      type: '"visible" | "single"',
      description:
        "How far the calendar's previous and next buttons move: all visible months, or one.",
    },
    {
      name: "firstDayOfWeek",
      type: '"sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat"',
      description: "The first column of the calendar. Default: the locale's.",
    },
    {
      name: "shouldCloseOnSelect",
      type: "boolean | (() => boolean)",
      description: "Whether choosing a range closes the popover. Default true.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: "flex-col",
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description:
        'Label, a Group with two DateInputs (slot="start" and slot="end") and a Button, description, FieldError and a Popover holding a Dialog and a RangeCalendar.',
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The picker's host element." },
  ],
  renderProps: [
    { name: "isFocusWithin", type: "boolean", description: "A part of the picker has focus." },
    { name: "isDisabled", type: "boolean", description: "The picker is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The picker is read only." },
    { name: "isRequired", type: "boolean", description: "The picker is required." },
    { name: "isInvalid", type: "boolean", description: "The range is invalid." },
    { name: "isOpen", type: "boolean", description: "The calendar popover is open." },
  ],
  dataAttributes: [
    { name: "data-focus-within", description: "Present while a part has focus." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-required", description: "Present while required." },
    { name: "data-invalid", description: "Present while invalid." },
    { name: "data-state", description: '"open" while the popover is open.' },
  ],
  keys: [
    { key: "Alt+ArrowDown / Alt+ArrowUp", action: "Opens the calendar popover." },
    { key: "Escape", action: "Closes the popover; focus returns to where it was." },
    { key: "Enter on a date", action: "Anchors the range, then ends it, commits and closes." },
    { key: "Left / Right", action: "Moves between segments, across the start and end inputs." },
  ],
  a11y: {
    role: "group",
    name: "Label, aria-label or aria-labelledby; the inputs are named Start Date and End Date",
    states: ["button: expanded", "dialog named by the button and the label"],
    notes: ["Each input is a group; the popover is a dialog."],
  },
  source: `const Demo = () => (
  <DateRangePicker
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
  >
    <Label>Stay</Label>
    <Group>
      <DateInput slot="start" />
      <span>–</span>
      <DateInput slot="end" />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <Text slot="description">Pick the first and the last night</Text>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar className="flex flex-col gap-[8px] w-fit">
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
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </Dialog>
    </Popover>
  </DateRangePicker>
);`,
};

export default doc;
