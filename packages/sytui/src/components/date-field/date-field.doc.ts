import { createElement } from "react";
import { CalendarDate, CalendarDateTime } from "@internationalized/date";
import type { ComponentDoc } from "../shared/doc.ts";
import { FieldError } from "../field-error/field-error.ts";
import { Label } from "../label/label.ts";
import { Text } from "../text/text.ts";
import { DateField, DateInput } from "./index.ts";

// #region demo
const Demo = () =>
  createElement(
    DateField,
    {
      defaultValue: new CalendarDate(2026, 6, 10),
      maxValue: new CalendarDate(2026, 12, 31),
      className: "flex flex-col gap-1",
    },
    createElement(Label, null, "Birthday"),
    createElement(DateInput),
    createElement(Text, { slot: "description" }, "Type digits, or step with the arrow keys"),
    createElement(FieldError),
  );
// #endregion

const variant = (props: Record<string, unknown>) => () =>
  createElement(DateField, { "aria-label": "Date", ...props }, createElement(DateInput));

export default {
  name: "DateField",
  slug: "date-field",
  group: "Date and time",
  description:
    "A date, and optionally a time, typed in segments in the order of the locale. Digits fill a segment and move on, and the arrow keys step it.",
  Demo,
  variants: [
    {
      title: "Date and time, 24 hours",
      Demo: variant({ defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30), hourCycle: 24 }),
    },
    {
      title: "Empty, with placeholders",
      Demo: variant({}),
    },
    {
      title: "Invalid and disabled",
      Demo: variant({
        defaultValue: new CalendarDate(2026, 6, 10),
        isInvalid: true,
        isDisabled: true,
      }),
    },
    {
      title: "Read only and required",
      Demo: variant({
        defaultValue: new CalendarDate(2026, 6, 10),
        isReadOnly: true,
        isRequired: true,
      }),
    },
  ],
  props: [
    { name: "value", type: "DateValue | null", description: "The date (controlled)." },
    {
      name: "defaultValue",
      type: "DateValue | null",
      description: "The initial date (uncontrolled).",
    },
    {
      name: "onChange",
      type: "(value: DateValue | null) => void",
      description: "Called with the date, of the type of the value, once every segment is filled.",
    },
    { name: "minValue", type: "DateValue", description: "The earliest valid date." },
    { name: "maxValue", type: "DateValue", description: "The latest valid date." },
    {
      name: "isDateUnavailable",
      type: "(date: DateValue) => boolean",
      description: "Marks dates that cannot be chosen; an unavailable value is invalid.",
    },
    {
      name: "placeholderValue",
      type: "DateValue",
      description: "The date an unfilled segment starts from when stepped.",
    },
    {
      name: "granularity",
      type: '"day" | "hour" | "minute" | "second"',
      description: "The smallest unit shown; a value with a time defaults to minutes.",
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
      description: "Pads single-digit segments with a zero.",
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
    {
      name: "isInvalid",
      type: "boolean",
      description:
        "Forces the invalid state; a defined value takes over from validate and the limits.",
    },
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
        '"native" holds an error back until the user leaves the field or the form submits, and blocks the submit; "aria" shows it live and never blocks.',
    },
    {
      name: "name",
      type: "string",
      description: "The key of the date (ISO text) in the Form's data and of its server errors.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the first segment on mount." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of DateFieldContext to read.",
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
      default: "flex flex-col",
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
    {
      key: "PageUp / PageDown",
      action: "Steps the segment by more (a year by 5, a minute by 15).",
    },
    { key: "Home / End", action: "Sets the segment to its smallest or largest value." },
    { key: "Backspace / Delete", action: "Removes the last digit; clears an era or AM/PM." },
    { key: "a / p", action: "Picks AM or PM (the first letter of an era picks it)." },
    { key: "Left / Right", action: "Moves between segments (reversed in a right-to-left locale)." },
    { key: "Tab", action: "Moves to the next segment, then out of the field." },
  ],
  a11y: {
    role: "group",
    name: "Label, aria-label or aria-labelledby; the segments are named Month, Day, Year...",
    states: ["spinbutton per segment: value, min, max, readonly, invalid"],
    notes: [
      'A segment says "Empty" while it has no value, and a month is spoken by name.',
      "Separators are hidden from assistive technology.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    DateField,
    {
      defaultValue: new CalendarDate(2026, 6, 10),
      maxValue: new CalendarDate(2026, 12, 31),
      className: "flex flex-col gap-1",
    },
    createElement(Label, null, "Birthday"),
    createElement(DateInput),
    createElement(Text, { slot: "description" }, "Type digits, or step with the arrow keys"),
    createElement(FieldError),
  );`,
} satisfies ComponentDoc;
