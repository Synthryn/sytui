import { createElement } from "react";
import { CalendarDate, CalendarDateTime } from "@internationalized/date";
import type { ComponentDoc } from "../shared/doc.ts";
import { DateField, DateInput, DateSegment } from "./index.ts";

// #region demo
const Demo = () =>
  createElement(
    DateField,
    { "aria-label": "Meeting", defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30) },
    createElement(DateInput, {
      className: "flex border border-border px-1 data-[focus-within]:border-ring",
      children: (segment) => createElement(DateSegment, { segment }),
    }),
  );
// #endregion

export default {
  name: "DateInput",
  slug: "date-input",
  group: "Date and time",
  description:
    "The row of segments of a DateField or TimeField. It calls children once per segment, in the order of the locale, and fills unset segments with their placeholders when focus leaves it.",
  Demo,
  variants: [
    {
      title: "Only the editable segments",
      Demo: () =>
        createElement(
          DateField,
          { "aria-label": "Day", defaultValue: new CalendarDate(2026, 6, 10) },
          createElement(DateInput, {
            children: (segment) =>
              segment.isEditable ? createElement(DateSegment, { segment }) : null,
          }),
        ),
    },
    {
      title: "Invalid and disabled",
      Demo: () =>
        createElement(
          DateField,
          {
            "aria-label": "Day",
            defaultValue: new CalendarDate(2026, 6, 10),
            isInvalid: true,
            isDisabled: true,
          },
          createElement(DateInput),
        ),
    },
    {
      title: "Read only",
      Demo: () =>
        createElement(
          DateField,
          { "aria-label": "Day", defaultValue: new CalendarDate(2026, 6, 10), isReadOnly: true },
          createElement(DateInput),
        ),
    },
    {
      title: "Small",
      Demo: () =>
        createElement(
          DateField,
          { "aria-label": "Day", defaultValue: new CalendarDate(2026, 6, 10) },
          createElement(DateInput, { size: "sm" }),
        ),
    },
  ],
  props: [
    {
      name: "children",
      type: "(segment: DateSegment) => ReactNode",
      default: "a DateSegment per segment",
      description: "Maps each segment to the element that shows it.",
    },
    {
      name: "size",
      type: '"sm" | "lg"',
      default: '"lg"',
      description:
        "Large is three rows tall with the segments on the middle row; small is one row, for a field in a table cell or a toolbar.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: "rounded box, focus-within and invalid ringed",
      description: "Replaces the default utilities; the row is reversed in a right-to-left locale.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of DateInputContext to read.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The row's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the input." },
    { name: "isFocusWithin", type: "boolean", description: "A segment has focus." },
    { name: "isDisabled", type: "boolean", description: "The field is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The field is read only." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over it." },
    { name: "data-focus-within", description: "Present while a segment has focus." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [
    { key: "Tab", action: "Moves to the next segment, then out of the field." },
    { key: "Left / Right", action: "Moves between segments." },
  ],
  a11y: {
    role: "none",
    name: "Named by the enclosing group",
    states: [],
    notes: ["The segments are the spinbuttons; DateInput only lays them out."],
  },
  source: `const Demo = () =>
  createElement(
    DateField,
    { "aria-label": "Meeting", defaultValue: new CalendarDateTime(2026, 6, 10, 14, 30) },
    createElement(DateInput, {
      className: "flex border border-border px-1 data-[focus-within]:border-ring",
      children: (segment) => createElement(DateSegment, { segment }),
    }),
  );`,
} satisfies ComponentDoc;
