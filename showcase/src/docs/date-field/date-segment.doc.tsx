import { CalendarDate, CalendarDateTime } from "@internationalized/date";
import type { ComponentDoc } from "../shared/doc.ts";
import { DateField, DateInput, DateSegment } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput>
      {(segment) => (
        <DateSegment
          segment={segment}
          className={[
            "px-0",
            "data-[placeholder]:text-muted-foreground",
            "data-[focused]:bg-ring",
            "data-[focused]:text-primary-foreground",
          ].join(" ")}
        />
      )}
    </DateInput>
  </DateField>
);
// #endregion

// #region variant: Placeholders
const PlaceholdersExample = () => (
  <DateField aria-label="Date">
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
// #endregion

// #region variant: Time with AM/PM
const TimeWithAMPM = () => (
  <DateField
    aria-label="Date"
    defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}
    hourCycle={12}
  >
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
// #endregion

// #region variant: Invalid and disabled
const InvalidAndDisabled = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
// #endregion

// #region variant: Read only
const ReadOnly = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly>
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
// #endregion

const doc: ComponentDoc = {
  name: "DateSegment",
  slug: "date-segment",
  group: "Date and time",
  description:
    "One part of a date or time: a spinbutton for the month, day, year, hour, minute, second, era or AM/PM, plain text for a separator. Digits fill it and move on; the arrow keys step it.",
  Demo,
  variants: [
    {
      title: "Placeholders",
      Demo: PlaceholdersExample,
      source: `const PlaceholdersExample = () => (
  <DateField aria-label="Date">
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);`,
    },
    {
      title: "Time with AM/PM",
      Demo: TimeWithAMPM,
      source: `const TimeWithAMPM = () => (
  <DateField
    aria-label="Date"
    defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}
    hourCycle={12}
  >
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);`,
    },
    {
      title: "Invalid and disabled",
      Demo: InvalidAndDisabled,
      source: `const InvalidAndDisabled = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);`,
    },
    {
      title: "Read only",
      Demo: ReadOnly,
      source: `const ReadOnly = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly>
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);`,
    },
  ],
  props: [
    {
      name: "segment",
      type: "DateSegment",
      description: "One of the segments DateInput passes to its children.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: "placeholder, focus and invalid tinted",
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
      default: "the segment's text",
      description: "Replaces the text the segment shows.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The segment's host element." },
  ],
  renderProps: [
    {
      name: "type",
      type: '"era" | "year" | "month" | "day" | "hour" | "minute" | "second" | "dayPeriod" | "literal"',
      description: "What the segment stands for.",
    },
    { name: "text", type: "string", description: "The value, or the placeholder while unfilled." },
    { name: "isPlaceholder", type: "boolean", description: "The segment has no value yet." },
    { name: "isHovered", type: "boolean", description: "The pointer is over the segment." },
    { name: "isFocused", type: "boolean", description: "The segment has focus." },
    { name: "isFocusVisible", type: "boolean", description: "The segment has focus by keyboard." },
    { name: "isDisabled", type: "boolean", description: "The field is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The segment cannot be edited." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
  ],
  dataAttributes: [
    { name: "data-type", description: "The segment type: month, day, year, literal..." },
    { name: "data-placeholder", description: "Present while the segment has no value." },
    { name: "data-hovered", description: "Present while the pointer is over it." },
    { name: "data-focused", description: "Present while focused." },
    { name: "data-focus-visible", description: "Present while focused by keyboard." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [
    { key: "0-9", action: "Fills the segment; moves on when no further digit could be typed." },
    { key: "Up / Down", action: "Steps the segment, wrapping at its ends." },
    { key: "PageUp / PageDown", action: "Steps by more (a year by 5, a minute by 15)." },
    { key: "Home / End", action: "Sets the smallest or largest value." },
    { key: "Backspace / Delete", action: "Removes the last digit; clears an era or AM/PM." },
    { key: "a / p", action: "Picks AM or PM; the first letter of an era picks it." },
    { key: "Left / Right", action: "Moves between segments." },
  ],
  a11y: {
    role: "spinbutton",
    name: "The segment type (Month, Day, Year, Hour, Minute, AM/PM...), in the locale",
    states: ["value (aria-valuenow, min, max, text)", "readonly", "invalid", "disabled"],
    notes: [
      'Value text is "Empty" while unfilled, the month by name, the hour with its AM/PM.',
      "A literal separator is hidden from assistive technology.",
    ],
  },
  source: `const Demo = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput>
      {(segment) => (
        <DateSegment
          segment={segment}
          className={[
            "px-0",
            "data-[placeholder]:text-muted-foreground",
            "data-[focused]:bg-ring",
            "data-[focused]:text-primary-foreground",
          ].join(" ")}
        />
      )}
    </DateInput>
  </DateField>
);`,
};

export default doc;
