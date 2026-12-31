import { CalendarDate, CalendarDateTime } from "@internationalized/date";
import type { ComponentDoc } from "../shared/doc.ts";
import { DateField, DateInput, DateSegment } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DateField aria-label="Meeting" defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}>
    <DateInput className="flex border border-border px-1 data-[focus-within]:border-ring">
      {(segment) => <DateSegment segment={segment} />}
    </DateInput>
  </DateField>
);
// #endregion

// #region variant: Only the editable segments
const OnlyTheEditableSegments = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput>
      {(segment) => (segment.isEditable ? <DateSegment segment={segment} /> : null)}
    </DateInput>
  </DateField>
);
// #endregion

// #region variant: Invalid and disabled
const InvalidAndDisabled = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <DateInput />
  </DateField>
);
// #endregion

// #region variant: Read only
const ReadOnly = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly>
    <DateInput />
  </DateField>
);
// #endregion

// #region variant: Small
const SmallExample = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput size="small" />
  </DateField>
);
// #endregion

const doc: ComponentDoc = {
  name: "DateInput",
  slug: "date-input",
  group: "Date and time",
  description:
    "The row of segments of a DateField or TimeField. It calls children once per segment, in the order of the locale, and fills unset segments with their placeholders when focus leaves it.",
  Demo,
  variants: [
    {
      title: "Only the editable segments",
      Demo: OnlyTheEditableSegments,
      source: `const OnlyTheEditableSegments = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput>
      {(segment) => (segment.isEditable ? <DateSegment segment={segment} /> : null)}
    </DateInput>
  </DateField>
);`,
    },
    {
      title: "Invalid and disabled",
      Demo: InvalidAndDisabled,
      source: `const InvalidAndDisabled = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <DateInput />
  </DateField>
);`,
    },
    {
      title: "Read only",
      Demo: ReadOnly,
      source: `const ReadOnly = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly>
    <DateInput />
  </DateField>
);`,
    },
    {
      title: "Small",
      Demo: SmallExample,
      source: `const SmallExample = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput size="small" />
  </DateField>
);`,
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
      type: '"small" | "default" | "large"',
      default: '"default"',
      description:
        "Height: small is one row (for table cells and toolbars), default two rows as pixels and three as characters, large three.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: "rounded box, focus-within and invalid ringed",
      description:
        "A string adds to the default utilities; a function replaces them. The row is reversed in a right-to-left locale.",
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
  source: `const Demo = () => (
  <DateField aria-label="Meeting" defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}>
    <DateInput className="flex border border-border px-1 data-[focus-within]:border-ring">
      {(segment) => <DateSegment segment={segment} />}
    </DateInput>
  </DateField>
);`,
};

export default doc;
