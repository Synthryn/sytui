import { CalendarDate, CalendarDateTime } from "@internationalized/date";
import type { ComponentDoc } from "../shared/doc.ts";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  DateInput,
  DatePicker,
  Dialog,
  FieldError,
  Group,
  Heading,
  Icon,
  Label,
  Popover,
  Text,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DatePicker defaultValue={new CalendarDate(2026, 6, 10)}>
    <Label>Appointment</Label>
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <Text slot="description">Alt+ArrowDown opens the calendar</Text>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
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
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);
// #endregion

// #region variant: With a time
const WithATime = () => (
  <DatePicker
    aria-label="Date"
    defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}
    hourCycle={24}
  >
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);
// #endregion

// #region variant: Invalid and disabled
const InvalidAndDisabled = () => (
  <DatePicker aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);
// #endregion

// #region variant: Read only and required
const ReadOnlyAndRequired = () => (
  <DatePicker aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly isRequired>
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);
// #endregion

const doc: ComponentDoc = {
  name: "DatePicker",
  slug: "date-picker",
  group: "Date and time",
  description:
    "A date, and optionally a time, typed in segments or picked from a calendar popover. Alt+ArrowDown opens it; Escape closes it.",
  Demo,
  variants: [
    {
      title: "With a time",
      Demo: WithATime,
      source: `const WithATime = () => (
  <DatePicker
    aria-label="Date"
    defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}
    hourCycle={24}
  >
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);`,
    },
    {
      title: "Invalid and disabled",
      Demo: InvalidAndDisabled,
      source: `const InvalidAndDisabled = () => (
  <DatePicker aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);`,
    },
    {
      title: "Read only and required",
      Demo: ReadOnlyAndRequired,
      source: `const ReadOnlyAndRequired = () => (
  <DatePicker aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly isRequired>
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);`,
    },
  ],
  props: [
    { name: "value", type: "DateValue | null", description: "The date (controlled)." },
    { name: "defaultValue", type: "DateValue | null", description: "The initial date." },
    {
      name: "onChange",
      type: "(value: DateValue | null) => void",
      description: "Called when a date is chosen or every segment is filled.",
    },
    { name: "minValue", type: "DateValue", description: "The earliest valid date." },
    { name: "maxValue", type: "DateValue", description: "The latest valid date." },
    {
      name: "isDateUnavailable",
      type: "(date: DateValue) => boolean",
      description: "Marks dates that cannot be chosen; an unavailable value is invalid.",
    },
    {
      name: "granularity",
      type: '"day" | "hour" | "minute" | "second"',
      description: "The smallest unit shown; a value with a time defaults to minutes.",
    },
    { name: "hourCycle", type: "12 | 24", description: "Overrides the locale's clock." },
    {
      name: "isOpen",
      type: "boolean",
      description: "Whether the popover is open (controlled).",
    },
    { name: "defaultOpen", type: "boolean", description: "Whether the popover starts open." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when the popover opens or closes.",
    },
    {
      name: "shouldCloseOnSelect",
      type: "boolean | (() => boolean)",
      default: "true",
      description: "Whether choosing a date closes the popover.",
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
      type: "(value: DateValue) => string | string[] | true | null | undefined",
      description: "Returns an error message for a value that is not acceptable.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native" (or the Form\'s)',
      description:
        '"native" holds an error back until a date is chosen, the user leaves the picker or the form submits, and blocks the submit; "aria" shows it live.',
    },
    {
      name: "name",
      type: "string",
      description: "The key of the date (ISO text) in the Form's data and of its server errors.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the first segment on mount." },
    { name: "slot", type: "string | null", description: "Names the slot of DatePickerContext." },
    { name: "id", type: "string", description: "Element id." },
    { name: "aria-label", type: "string", description: "Names the group." },
    { name: "aria-labelledby", type: "string", description: "Id of an element naming the group." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the group.",
    },
    {
      name: "placeholderValue",
      type: "DateValue",
      description:
        "The date that shapes the placeholder segments and the month the calendar opens on.",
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
      name: "className",
      type: "string | (values) => string",
      default: "flex-col",
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description:
        'Label, a Group with a DateInput and a Button, Text slot="description", FieldError and a Popover holding a Dialog and a Calendar.',
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The picker's host element." },
  ],
  renderProps: [
    { name: "isFocusWithin", type: "boolean", description: "A part of the picker has focus." },
    { name: "isDisabled", type: "boolean", description: "The picker is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The picker is read only." },
    { name: "isRequired", type: "boolean", description: "The picker is required." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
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
    { key: "Escape", action: "Closes the popover; focus returns to the segment or button." },
    { key: "Enter / Space on a date", action: "Chooses the date, commits it and closes." },
    { key: "0-9, Up / Down, Left / Right", action: "Edit and move between segments." },
  ],
  a11y: {
    role: "group",
    name: "Label, aria-label or aria-labelledby; the button is named Calendar plus the group's name",
    states: ["button: expanded", "dialog named by the button and the label"],
    notes: [
      "The popover is a dialog; a chosen date is committed with the time of the value, or a placeholder time.",
    ],
  },
  source: `const Demo = () => (
  <DatePicker defaultValue={new CalendarDate(2026, 6, 10)}>
    <Label>Appointment</Label>
    <Group>
      <DateInput />
      <Button>
        <Icon name="chevron-down" />
      </Button>
    </Group>
    <Text slot="description">Alt+ArrowDown opens the calendar</Text>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar className="flex flex-col gap-[8px] w-fit">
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
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);`,
};

export default doc;
