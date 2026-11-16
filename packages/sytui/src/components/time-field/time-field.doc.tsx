import { Time } from "@internationalized/date";
import type { ComponentDoc } from "../shared/doc.ts";
import { DateInput } from "../date-field/index.ts";
import { FieldError } from "../field-error/field-error.ts";
import { Label } from "../label/label.ts";
import { Text } from "../text/text.ts";
import { TimeField } from "./index.ts";

// #region demo
const Demo = () => (
  <TimeField defaultValue={new Time(14, 30)} className="flex flex-col gap-1">
    <Label>Alarm</Label>
    <DateInput />
    <Text slot="description">Type digits, then a or p</Text>
    <FieldError />
  </TimeField>
);
// #endregion

// #region variant: With seconds, 24 hours
const WithSeconds24Hours = () => (
  <TimeField aria-label="Time" defaultValue={new Time(9, 5, 7)} granularity="second" hourCycle={24}>
    <DateInput />
  </TimeField>
);
// #endregion

// #region variant: Empty, with placeholders
const EmptyWithPlaceholders = () => (
  <TimeField aria-label="Time">
    <DateInput />
  </TimeField>
);
// #endregion

// #region variant: Out of range
const OutOfRange = () => (
  <TimeField
    aria-label="Time"
    defaultValue={new Time(15)}
    maxValue={new Time(12)}
    validationBehavior="aria"
  >
    <DateInput />
  </TimeField>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <TimeField aria-label="Time" defaultValue={new Time(14, 30)} isDisabled>
    <DateInput />
  </TimeField>
);
// #endregion

// #region variant: Read only and required
const ReadOnlyAndRequired = () => (
  <TimeField aria-label="Time" defaultValue={new Time(14, 30)} isReadOnly isRequired>
    <DateInput />
  </TimeField>
);
// #endregion

export default {
  name: "TimeField",
  slug: "time-field",
  group: "Date and time",
  description:
    "A time typed in segments: hour, minute, optionally seconds, and AM/PM on a 12-hour clock. Digits fill a segment and move on, and the arrow keys step it.",
  Demo,
  variants: [
    {
      title: "With seconds, 24 hours",
      Demo: WithSeconds24Hours,
      source: `const WithSeconds24Hours = () => (
  <TimeField aria-label="Time" defaultValue={new Time(9, 5, 7)} granularity="second" hourCycle={24}>
    <DateInput />
  </TimeField>
);`,
    },
    {
      title: "Empty, with placeholders",
      Demo: EmptyWithPlaceholders,
      source: `const EmptyWithPlaceholders = () => (
  <TimeField aria-label="Time">
    <DateInput />
  </TimeField>
);`,
    },
    {
      title: "Out of range",
      Demo: OutOfRange,
      source: `const OutOfRange = () => (
  <TimeField
    aria-label="Time"
    defaultValue={new Time(15)}
    maxValue={new Time(12)}
    validationBehavior="aria"
  >
    <DateInput />
  </TimeField>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <TimeField aria-label="Time" defaultValue={new Time(14, 30)} isDisabled>
    <DateInput />
  </TimeField>
);`,
    },
    {
      title: "Read only and required",
      Demo: ReadOnlyAndRequired,
      source: `const ReadOnlyAndRequired = () => (
  <TimeField aria-label="Time" defaultValue={new Time(14, 30)} isReadOnly isRequired>
    <DateInput />
  </TimeField>
);`,
    },
  ],
  props: [
    { name: "value", type: "TimeValue | null", description: "The time (controlled)." },
    {
      name: "defaultValue",
      type: "TimeValue | null",
      description: "The initial time (uncontrolled).",
    },
    {
      name: "onChange",
      type: "(value: Time | null) => void",
      description: "Called with the time once every segment is filled.",
    },
    { name: "minValue", type: "TimeValue", description: "The earliest valid time." },
    { name: "maxValue", type: "TimeValue", description: "The latest valid time." },
    {
      name: "placeholderValue",
      type: "TimeValue",
      description: "The time an unfilled segment starts from when stepped.",
    },
    {
      name: "granularity",
      type: '"hour" | "minute" | "second"',
      default: '"minute"',
      description: "The smallest unit shown.",
    },
    {
      name: "hourCycle",
      type: "12 | 24",
      description: "Overrides the locale's 12 or 24 hour clock.",
    },
    {
      name: "hideTimeZone",
      type: "boolean",
      default: "false",
      description: "Hides the time zone of a zoned value.",
    },
    {
      name: "shouldForceLeadingZeros",
      type: "boolean",
      description: "Pads a single-digit hour with a zero.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Blocks editing and focus.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the segments focusable but not editable.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description:
        "Marks the field required (data-required); with native validation an empty value is invalid (valueMissing) and blocks a Form submit.",
    },
    { name: "isInvalid", type: "boolean", description: "Forces the invalid state." },
    {
      name: "validate",
      type: "(value: TimeValue) => string | string[] | true | null | undefined",
      description: "Returns an error message for a value that is not acceptable.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native" (or the Form\'s)',
      description:
        '"native" holds an error back until the user leaves the field or the form submits, and blocks the submit; "aria" shows it live and never blocks.',
    },
    {
      name: "name",
      type: "string",
      description:
        "The key of the time (ISO text, 14:30:00) in the Form's data and of its server errors.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the first segment on mount." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of TimeFieldContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    { name: "aria-label", type: "string", description: "Names the group." },
    { name: "aria-labelledby", type: "string", description: "Id of an element naming the group." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the group.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: "flex-col",
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: 'Label, DateInput, a Text slot="description" and FieldError.',
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    { name: "isFocusWithin", type: "boolean", description: "A segment has focus." },
    { name: "isDisabled", type: "boolean", description: "The field is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The field is read only." },
    { name: "isRequired", type: "boolean", description: "The field is required." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
  ],
  dataAttributes: [
    { name: "data-focus-within", description: "Present while a segment has focus." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-required", description: "Present while required." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [
    { key: "0-9", action: "Fills the segment; moves on when no further digit could be typed." },
    { key: "Up / Down", action: "Steps the segment, wrapping at its ends." },
    { key: "PageUp / PageDown", action: "Steps the hour by 2, the minute and second by 15." },
    { key: "Home / End", action: "Sets the segment to its smallest or largest value." },
    { key: "Backspace / Delete", action: "Removes the last digit; clears AM/PM." },
    { key: "a / p", action: "Picks AM or PM." },
    { key: "Left / Right", action: "Moves between segments (reversed in a right-to-left locale)." },
  ],
  a11y: {
    role: "group",
    name: "Label, aria-label or aria-labelledby; the segments are named Hour, Minute, AM/PM",
    states: ["spinbutton per segment: value, min, max, readonly, invalid"],
    notes: ['A segment says "Empty" while it has no value.'],
  },
  source: `const Demo = () => (
  <TimeField defaultValue={new Time(14, 30)} className="flex flex-col gap-1">
    <Label>Alarm</Label>
    <DateInput />
    <Text slot="description">Type digits, then a or p</Text>
    <FieldError />
  </TimeField>
);`,
} satisfies ComponentDoc;
