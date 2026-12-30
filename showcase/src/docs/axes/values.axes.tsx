import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  ColorSwatch,
  ColorSwatchPicker,
  ColorSwatchPickerItem,
  ColorThumb,
  DateField,
  DateInput,
  DatePicker,
  DateRangePicker,
  DateSegment,
  FieldError,
  Group,
  Heading,
  Icon,
  Input,
  Label,
  Meter,
  Popover,
  ProgressBar,
  RangeCalendar,
  Slider,
  SliderTrack,
  SliderThumb,
  TextArea,
  TextField,
  TimeField,
  type FieldSize,
} from "@synthryn/sytui";
import { CalendarDate, Time } from "@internationalized/date";
import type { ReactElement } from "react";
import {
  axesOf,
  every,
  propState,
  flagsOf,
  marksOf,
  DISABLED,
  POINTED,
  REST,
  PRESS_TO_OPEN,
  type StateProps,
  type StateValue,
} from "../shared/axes.ts";
import { useFieldHeld, useThumbHeld } from "../shared/held.ts";

const INVALID = propState("isInvalid", "Invalid");
const READ_ONLY = propState("isReadOnly", "Read-only");
const REQUIRED = propState("isRequired", "Required");
/** A state the component draws like rest: a switch in the playground, no column. */
const unseen = (state: StateValue): StateValue => ({ ...state, playOnly: true });
const CALENDAR_STATES: readonly StateValue[] = [
  ...POINTED,
  DISABLED,
  unseen(INVALID),
  unseen(READ_ONLY),
];

const [, HOVER, , FOCUS] = POINTED;
/** A field takes the pointer and the keyboard as a whole; it has no press. */
const FIELD_STATES: readonly StateValue[] = [
  REST,
  ...(HOVER === undefined ? [] : [HOVER]),
  ...(FOCUS === undefined ? [] : [FOCUS]),
  DISABLED,
  INVALID,
  READ_ONLY,
];

const sizes = every<FieldSize>()({ small: "Small", default: "Default", large: "Large" });
const sizeOf = (id: string): FieldSize => (id === "small" || id === "large" ? id : "default");

// The fourteenth of June 2026 is a Sunday, one of the days that cannot be picked.
const day = new CalendarDate(2026, 6, 14);
const weekend = (date: { day: number }): boolean => date.day % 7 < 2;
const range = { start: day.add({ days: -2 }), end: day.add({ days: 1 }) };
const UNAVAILABLE: StateValue = {
  id: "isDateUnavailable",
  label: "Days that cannot be picked",
  kind: "prop",
  props: { isDateUnavailable: weekend },
};

/** The day a held pointer or keyboard is on. */
const HELD_DAY = 18;

/** The month, its weekday names and the arrows: the same parts as the examples. */
/** `monthParts` as the code samples write them, indented for a place inside `<Calendar>`. */
const monthCode = (indent: string): string =>
  [
    '<Button slot="previous"><Icon name="chevron-left" /></Button>',
    "<Heading />",
    '<Button slot="next"><Icon name="chevron-right" /></Button>',
    "<CalendarGrid>",
    "  <CalendarGridHeader>",
    "    {(name) => <CalendarHeaderCell>{name}</CalendarHeaderCell>}",
    "  </CalendarGridHeader>",
    "  <CalendarGridBody>{(date) => <CalendarCell date={date} />}</CalendarGridBody>",
    "</CalendarGrid>",
  ]
    .map((line) => indent + line)
    .join("\n");

const monthParts = (marks: StateProps): ReactElement => (
  <>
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
        {(name: string) => <CalendarHeaderCell>{name}</CalendarHeaderCell>}
      </CalendarGridHeader>
      <CalendarGridBody>
        {(date: CalendarDate) => (
          <CalendarCell date={date} {...(date.day === HELD_DAY ? marks : {})} />
        )}
      </CalendarGridBody>
    </CalendarGrid>
  </>
);

/** Only the authored props of a held or set state; the marks go to the part that shows them. */
const authored = (props: StateProps): StateProps =>
  Object.fromEntries(Object.entries(props).filter(([name]) => !name.startsWith("data-")));

export const calendarAxes = axesOf({
  states: [...CALENDAR_STATES, UNAVAILABLE],
  cell: 37,
  draw: (_row, _size, props) => (
    <Calendar
      aria-label="Day"
      defaultValue={day.add({ days: -4 })}
      className="flex flex-col w-fit"
      {...authored(props)}
    >
      {monthParts(marksOf(props))}
    </Calendar>
  ),
  code: (_row, _size, props) => `<Calendar${flagsOf(props)}>
${monthCode("  ")}
</Calendar>`,
});

export const rangeCalendarAxes = axesOf({
  states: [...CALENDAR_STATES, UNAVAILABLE],
  cell: 37,
  draw: (_row, _size, props) => (
    <RangeCalendar
      aria-label="Stay"
      defaultValue={{ start: day.add({ days: -5 }), end: day.add({ days: -3 }) }}
      className="flex flex-col w-fit"
      {...authored(props)}
    >
      {monthParts(marksOf(props))}
    </RangeCalendar>
  ),
  code: (_row, _size, props) => `<RangeCalendar${flagsOf(props)}>
${monthCode("  ")}
</RangeCalendar>`,
});

/** The segments of a date or time; a held focus shows on the field and on one segment. */
function Segments(props: { size: FieldSize; state: StateProps; slot?: string }): ReactElement {
  const held = useFieldHeld(props.size !== "small", props.state);
  const marks = marksOf(props.state);
  return (
    <DateInput
      size={props.size}
      className={held}
      {...(props.slot === undefined ? {} : { slot: props.slot })}
    >
      {(segment) => (
        <DateSegment
          segment={segment}
          {...(segment.type === "day" || segment.type === "minute" ? marks : {})}
        />
      )}
    </DateInput>
  );
}

export const dateFieldAxes = axesOf({
  sizes,
  states: [...FIELD_STATES, UNAVAILABLE],
  omitted: { isRequired: { omit: "Only the label shows it." } },
  cell: 22,
  draw: (_row, size, props) => (
    <DateField aria-label="Day" defaultValue={day} validationBehavior="aria" {...authored(props)}>
      <Segments size={sizeOf(size)} state={props} />
      <FieldError />
    </DateField>
  ),
  code: (_row, size, props) =>
    `<DateField${flagsOf(props)}>\n  <DateInput${size === "default" ? "" : ` size="${size}"`} />\n</DateField>`,
});

export const timeFieldAxes = axesOf({
  sizes,
  states: FIELD_STATES,
  omitted: { isRequired: { omit: "Only the label shows it." } },
  cell: 18,
  draw: (_row, size, props) => (
    <TimeField aria-label="Alarm" defaultValue={new Time(14, 30)} {...authored(props)}>
      <Segments size={sizeOf(size)} state={props} />
      <FieldError />
    </TimeField>
  ),
  code: (_row, size, props) =>
    `<TimeField${flagsOf(props)}>\n  <DateInput${size === "default" ? "" : ` size="${size}"`} />\n</TimeField>`,
});

/** The bordered box of a picker: its segments and the button that opens the calendar. */
function PickerGroup(props: {
  size: FieldSize;
  state: StateProps;
  children: ReactElement;
}): ReactElement {
  const held = useFieldHeld(props.size !== "small", props.state);
  return (
    <Group size={props.size} className={held}>
      {props.children}
      <Button aria-label="Open the calendar">
        <Icon name="chevron-down" />
      </Button>
    </Group>
  );
}

export const datePickerAxes = axesOf({
  omitted: { ...PRESS_TO_OPEN, isRequired: { omit: "Only the label shows it." } },
  opens: true,
  sizes,
  states: [...FIELD_STATES, UNAVAILABLE],
  cell: 28,
  draw: (_row, size, props, open) => (
    <DatePicker
      aria-label="Day"
      defaultValue={day}
      validationBehavior="aria"
      {...authored(props)}
      {...open}
    >
      <PickerGroup size={sizeOf(size)} state={props}>
        <DateInput />
      </PickerGroup>
      <Popover>
        <Calendar aria-label="Day" className="flex flex-col gap-1 w-fit">
          {monthParts({})}
        </Calendar>
      </Popover>
    </DatePicker>
  ),
  code: (_row, size, props) => `<DatePicker${flagsOf(props)}>
  <Group${size === "default" ? "" : ` size="${size}"`}>
    <DateInput />
    <Button><Icon name="chevron-down" /></Button>
  </Group>
  <Popover>
    <Calendar>
${monthCode("      ")}
    </Calendar>
  </Popover>
</DatePicker>`,
});

export const dateRangePickerAxes = axesOf({
  omitted: { ...PRESS_TO_OPEN, isRequired: { omit: "Only the label shows it." } },
  opens: true,
  sizes,
  states: [...FIELD_STATES, UNAVAILABLE],
  cell: 40,
  draw: (_row, size, props, open) => (
    <DateRangePicker
      aria-label="Stay"
      defaultValue={range}
      validationBehavior="aria"
      {...authored(props)}
      {...open}
    >
      <PickerGroup size={sizeOf(size)} state={props}>
        <>
          <DateInput slot="start" />
          <span>→</span>
          <DateInput slot="end" />
        </>
      </PickerGroup>
      <Popover>
        <RangeCalendar aria-label="Stay" className="flex flex-col gap-1 w-fit">
          {monthParts({})}
        </RangeCalendar>
      </Popover>
    </DateRangePicker>
  ),
  code: (_row, size, props) => `<DateRangePicker${flagsOf(props)}>
  <Group${size === "default" ? "" : ` size="${size}"`}>
    <DateInput slot="start" />
    <span>→</span>
    <DateInput slot="end" />
    <Button><Icon name="chevron-down" /></Button>
  </Group>
  <Popover>
    <RangeCalendar>
${monthCode("      ")}
    </RangeCalendar>
  </Popover>
</DateRangePicker>`,
});

function Notes(props: { size: FieldSize; state: StateProps }): ReactElement {
  const held = useFieldHeld(props.size !== "small", props.state);
  return (
    <TextField aria-label="Notes" defaultValue={"First\nSecond"} {...authored(props.state)}>
      <TextArea size={props.size} className={held} />
      <FieldError>Too short</FieldError>
    </TextField>
  );
}

export const textAreaAxes = axesOf({
  sizes,
  states: FIELD_STATES,
  omitted: { isRequired: { omit: "Only the label shows it." } },
  cell: 22,
  draw: (_row, size, props) => <Notes size={sizeOf(size)} state={props} />,
  code: (_row, size, props) =>
    `<TextField${flagsOf(props)}>\n  <TextArea${size === "default" ? "" : ` size="${size}"`} />\n</TextField>`,
});

export const fieldErrorAxes = axesOf({
  states: [REST, INVALID],
  cell: 24,
  draw: (_row, _size, props) => (
    <TextField aria-label="Email" defaultValue="ada@" {...props}>
      <Input />
      <FieldError>Not an email address</FieldError>
    </TextField>
  ),
  code: (_row, _size, props) =>
    `<TextField${flagsOf(props)}>\n  <Input />\n  <FieldError>Not an email address</FieldError>\n</TextField>`,
});

export const labelAxes = axesOf({
  states: [REST, DISABLED, INVALID, REQUIRED],
  cell: 24,
  draw: (_row, _size, props) => (
    <TextField {...props}>
      <Label>Email</Label>
      <Input />
    </TextField>
  ),
  code: (_row, _size, props) =>
    `<TextField${flagsOf(props)}>\n  <Label>Email</Label>\n  <Input />\n</TextField>`,
});

function AccentField(props: { size: FieldSize; state: StateProps }): ReactElement {
  const held = useFieldHeld(props.size !== "small", props.state);
  return (
    <ColorPicker defaultValue="#e5484d">
      <ColorField aria-label="Accent" {...authored(props.state)}>
        <Group size={props.size} className={held}>
          <ColorSwatch />
          <Input />
        </Group>
        <FieldError />
      </ColorField>
    </ColorPicker>
  );
}

export const colorFieldAxes = axesOf({
  sizes,
  states: FIELD_STATES,
  omitted: { isRequired: { omit: "Only the label shows it." } },
  cell: 22,
  draw: (_row, size, props) => <AccentField size={sizeOf(size)} state={props} />,
  code: (_row, size, props) => `<ColorField${flagsOf(props)}>
  <Group${size === "default" ? "" : ` size="${size}"`}>
    <ColorSwatch />
    <Input />
  </Group>
</ColorField>`,
});

export const colorPickerAxes = axesOf({
  gridless: true,
  cell: 24,
  draw: () => (
    <ColorPicker defaultValue="#30a46c">
      <div className="flex flex-row gap-1">
        <ColorSwatch />
        <ColorSlider aria-label="Hue" channel="hue" colorSpace="hsl" className="w-[16ch]">
          <SliderTrack>
            <ColorThumb />
          </SliderTrack>
        </ColorSlider>
      </div>
    </ColorPicker>
  ),
  code: () => `<ColorPicker defaultValue="#30a46c">
  <ColorSwatch />
  <ColorSlider channel="hue" colorSpace="hsl">
    <SliderTrack>
      <ColorThumb />
    </SliderTrack>
  </ColorSlider>
</ColorPicker>`,
});

const THUMB_STATES: readonly StateValue[] = [
  REST,
  ...(FOCUS === undefined ? [] : [FOCUS]),
  unseen(DISABLED),
];
const thumbOmitted = {
  isHovered: { omit: "A colour thumb looks the same under the pointer." },
  isPressed: { omit: "A colour thumb looks the same while pressed." },
};

function HeldThumb(props: { state: StateProps }): ReactElement {
  return <ColorThumb className={useThumbHeld(props.state)} />;
}

export const colorAreaAxes = axesOf({
  states: THUMB_STATES,
  omitted: thumbOmitted,
  cell: 24,
  draw: (_row, _size, props) => (
    <ColorArea
      aria-label="Saturation and brightness"
      defaultValue="hsb(210, 70%, 80%)"
      colorSpace="hsb"
      xChannel="saturation"
      yChannel="brightness"
      {...authored(props)}
    >
      <HeldThumb state={props} />
    </ColorArea>
  ),
  code: (_row, _size, props) =>
    `<ColorArea${flagsOf(props)} xChannel="saturation" yChannel="brightness">\n  <ColorThumb />\n</ColorArea>`,
});

const channels = every<"hue" | "saturation" | "lightness" | "alpha">()({
  hue: "Hue",
  saturation: "Saturation",
  lightness: "Lightness",
  alpha: "Alpha",
});

export const colorSliderAxes = axesOf({
  rowName: "Channel",
  rows: channels,
  states: THUMB_STATES,
  omitted: thumbOmitted,
  cell: 22,
  draw: (row, _size, props) => (
    <ColorSlider
      aria-label={row}
      channel={row === "saturation" || row === "lightness" || row === "alpha" ? row : "hue"}
      defaultValue="hsla(210, 80%, 50%, 0.6)"
      className="flex flex-col w-[18ch]"
      {...authored(props)}
    >
      <SliderTrack>
        <HeldThumb state={props} />
      </SliderTrack>
    </ColorSlider>
  ),
  code: (row, _size, props) =>
    `<ColorSlider channel="${row}"${flagsOf(props)}>\n  <SliderTrack>\n    <ColorThumb />\n  </SliderTrack>\n</ColorSlider>`,
});

export const colorSwatchAxes = axesOf({
  rowName: "Colour",
  rows: [
    { id: "solid", label: "Solid" },
    { id: "alpha", label: "Half transparent" },
  ],
  cell: 18,
  draw: (row) => <ColorSwatch color={row === "alpha" ? "#3b82f680" : "#3b82f6"} />,
  code: (row) => `<ColorSwatch color="${row === "alpha" ? "#3b82f680" : "#3b82f6"}" />`,
});

export const colorSwatchPickerAxes = axesOf({
  states: THUMB_STATES,
  omitted: {
    isHovered: { omit: "A swatch looks the same under the pointer." },
    isPressed: { omit: "A swatch looks the same while pressed." },
  },
  cell: 20,
  draw: (_row, _size, props) => {
    const off = props.isDisabled === true ? { isDisabled: true } : {};
    return (
      <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c">
        <ColorSwatchPickerItem color="#e5484d" {...off} {...marksOf(props)} />
        <ColorSwatchPickerItem color="#30a46c" {...off} />
        <ColorSwatchPickerItem color="#3b82f6" {...off} />
      </ColorSwatchPicker>
    );
  },
  code: (_row, _size, props) => `<ColorSwatchPicker aria-label="Accent">
  <ColorSwatchPickerItem color="#e5484d"${flagsOf(props)} />
  <ColorSwatchPickerItem color="#30a46c"${flagsOf(props)} />
</ColorSwatchPicker>`,
});

const orientations = every<"horizontal" | "vertical">()({
  horizontal: "Horizontal",
  vertical: "Vertical",
});

export const sliderAxes = axesOf({
  rowName: "Orientation",
  rows: orientations,
  states: [
    ...POINTED.filter(({ id }) => id !== "isPressed"),
    { id: "isDragging", label: "Dragging", kind: "held", props: { "data-dragging": "true" } },
    DISABLED,
  ],
  omitted: { isPressed: { omit: "A press starts a drag." } },
  cell: 22,
  draw: (row, _size, props) => (
    <Slider
      aria-label="Volume"
      orientation={row === "vertical" ? "vertical" : "horizontal"}
      defaultValue={40}
      className={row === "vertical" ? "flex flex-col h-[6lh]" : "flex flex-col w-[18ch]"}
      {...authored(props)}
    >
      <SliderTrack>
        <SliderThumb {...marksOf(props)} />
      </SliderTrack>
    </Slider>
  ),
  code: (row, _size, props) =>
    `<Slider orientation="${row}"${flagsOf(props)}>\n  <SliderTrack>\n    <SliderThumb />\n  </SliderTrack>\n</Slider>`,
});

const values = [
  { id: "0", label: "Empty" },
  { id: "42", label: "Part" },
  { id: "100", label: "Full" },
];

export const meterAxes = axesOf({
  rowName: "Value",
  rows: values,
  cell: 24,
  draw: (row) => <Meter aria-label="Disk use" value={Number(row)} locale="en-US" />,
  code: (row) => `<Meter value={${row}} />`,
});

export const progressBarAxes = axesOf({
  rowName: "Value",
  rows: [...values, { id: "isIndeterminate", label: "Unknown" }],
  cell: 24,
  draw: (row) =>
    row === "isIndeterminate" ? (
      <ProgressBar aria-label="Upload" isIndeterminate />
    ) : (
      <ProgressBar aria-label="Upload" value={Number(row)} locale="en-US" />
    ),
  code: (row) =>
    row === "isIndeterminate"
      ? "<ProgressBar isIndeterminate />"
      : `<ProgressBar value={${row}} />`,
});
