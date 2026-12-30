import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  ColorSwatch,
  ColorSwatchPicker,
  ColorSwatchPickerItem,
  ColorThumb,
  ComboBox,
  DateField,
  DateInput,
  DatePicker,
  DateRangePicker,
  FieldError,
  Group,
  Heading,
  Icon,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Meter,
  NumberField,
  Popover,
  ProgressBar,
  RangeCalendar,
  SearchField,
  Slider,
  SliderTrack,
  SliderThumb,
  TextArea,
  TextField,
  TimeField,
  type FieldSize,
} from "@synthryn/sytui";
import { CalendarDate, Time } from "@internationalized/date";
import { axesOf, every, flagsOf, REST, type StateValue, PRESS_TO_OPEN } from "../shared/axes.ts";

const prop = (id: "isDisabled" | "isInvalid" | "isReadOnly", label: string): StateValue => ({
  id,
  label,
  kind: "prop",
  props: { [id]: true },
});
const DISABLED = prop("isDisabled", "Disabled");
const INVALID = prop("isInvalid", "Invalid");
const READ_ONLY = prop("isReadOnly", "Read-only");
const EDITABLE: readonly StateValue[] = [REST, DISABLED, INVALID, READ_ONLY];

const sizes = every<FieldSize>()({ small: "Small", default: "Default", large: "Large" });
const sizeOf = (id: string): FieldSize => (id === "small" || id === "large" ? id : "default");

const day = new CalendarDate(2026, 6, 10);
const weekend = (date: { day: number }): boolean => date.day % 7 < 2;
const range = { start: day, end: day.add({ days: 3 }) };
const UNAVAILABLE: StateValue = {
  id: "isDateUnavailable",
  label: "Days that cannot be picked",
  kind: "prop",
  props: {},
};

const month = (
  <Calendar aria-label="Day" className="flex flex-col w-fit">
    <Heading />
    <CalendarGrid>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);

export const calendarAxes = axesOf({
  states: [...EDITABLE, UNAVAILABLE],
  cell: 37,
  draw: (_row, _size, props) => (
    <Calendar aria-label="Day" defaultValue={day} className="flex flex-col w-fit" {...props}>
      <Heading />
      <CalendarGrid>
        <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
      </CalendarGrid>
    </Calendar>
  ),
  code: (_row, _size, props) => `<Calendar${flagsOf(props)}>…</Calendar>`,
});

export const rangeCalendarAxes = axesOf({
  states: EDITABLE,
  cell: 37,
  draw: (_row, _size, props) => (
    <RangeCalendar
      aria-label="Stay"
      defaultValue={range}
      className="flex flex-col w-fit"
      {...props}
    >
      <Heading />
      <CalendarGrid>
        <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
      </CalendarGrid>
    </RangeCalendar>
  ),
  code: (_row, _size, props) => `<RangeCalendar${flagsOf(props)}>…</RangeCalendar>`,
});

export const dateFieldAxes = axesOf({
  sizes,
  states: [...EDITABLE, UNAVAILABLE],
  cell: 22,
  draw: (_row, size, props) => (
    <DateField aria-label="Day" defaultValue={day} isDateUnavailable={weekend} {...props}>
      <DateInput size={sizeOf(size)} />
      <FieldError />
    </DateField>
  ),
  code: (_row, size, props) =>
    `<DateField${flagsOf(props)}><DateInput size="${size}" /></DateField>`,
});

export const timeFieldAxes = axesOf({
  states: EDITABLE,
  cell: 18,
  draw: (_row, _size, props) => (
    <TimeField aria-label="Alarm" defaultValue={new Time(14, 30)} {...props}>
      <DateInput />
      <FieldError />
    </TimeField>
  ),
  code: (_row, _size, props) => `<TimeField${flagsOf(props)}>…</TimeField>`,
});

export const datePickerAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  states: [...EDITABLE, UNAVAILABLE],
  cell: 28,
  draw: (_row, _size, props, live, open) => (
    <DatePicker
      aria-label="Day"
      defaultValue={day}
      isDateUnavailable={weekend}
      {...props}
      {...open}
    >
      <Group>
        <DateInput />
        <Button excludeFromTabOrder={!live}>
          <Icon name="chevron-down" />
        </Button>
      </Group>
      <Popover>{month}</Popover>
    </DatePicker>
  ),
  code: (_row, _size, props) => `<DatePicker${flagsOf(props)}>…</DatePicker>`,
});

export const dateRangePickerAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  opens: true,
  states: [...EDITABLE, UNAVAILABLE],
  cell: 40,
  draw: (_row, _size, props, live, open) => (
    <DateRangePicker
      aria-label="Stay"
      defaultValue={range}
      isDateUnavailable={weekend}
      {...props}
      {...open}
    >
      <Group>
        <DateInput slot="start" />
        <DateInput slot="end" />
        <Button excludeFromTabOrder={!live}>
          <Icon name="chevron-down" />
        </Button>
      </Group>
      <Popover>
        <RangeCalendar aria-label="Stay">
          <Heading />
          <CalendarGrid>
            <CalendarGridBody>
              {(date: CalendarDate) => <CalendarCell date={date} />}
            </CalendarGridBody>
          </CalendarGrid>
        </RangeCalendar>
      </Popover>
    </DateRangePicker>
  ),
  code: (_row, _size, props) => `<DateRangePicker${flagsOf(props)}>…</DateRangePicker>`,
});

export const comboBoxAxes = axesOf({
  states: EDITABLE,
  cell: 24,
  draw: (_row, _size, props, live) => (
    <ComboBox aria-label="Fruit" defaultInputValue="Apple" {...props}>
      <Group>
        <Input excludeFromTabOrder={!live} />
        <Button excludeFromTabOrder={!live}>
          <Icon name="chevron-down" />
        </Button>
      </Group>
      <FieldError />
      <Popover>
        <ListBox>
          <ListBoxItem id="apple">Apple</ListBoxItem>
          <ListBoxItem id="pear">Pear</ListBoxItem>
        </ListBox>
      </Popover>
    </ComboBox>
  ),
  code: (_row, _size, props) => `<ComboBox${flagsOf(props)}>…</ComboBox>`,
});

export const searchFieldAxes = axesOf({
  states: EDITABLE,
  cell: 24,
  draw: (_row, _size, props, live) => (
    <SearchField aria-label="Search" defaultValue="kitty" {...props}>
      <Input excludeFromTabOrder={!live} />
    </SearchField>
  ),
  code: (_row, _size, props) => `<SearchField${flagsOf(props)}><Input /></SearchField>`,
});

export const numberFieldAxes = axesOf({
  states: EDITABLE,
  cell: 24,
  draw: (_row, _size, props, live) => (
    <NumberField aria-label="Quantity" defaultValue={3} {...props}>
      <Group>
        <Input excludeFromTabOrder={!live} />
        <Button slot="decrement" excludeFromTabOrder={!live}>
          <Icon name="minus" />
        </Button>
        <Button slot="increment" excludeFromTabOrder={!live}>
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
  ),
  code: (_row, _size, props) => `<NumberField${flagsOf(props)}>…</NumberField>`,
});

export const textAreaAxes = axesOf({
  states: EDITABLE,
  cell: 22,
  draw: (_row, _size, props, live) => (
    <TextField aria-label="Notes" defaultValue={"First\nSecond"} {...props}>
      <TextArea excludeFromTabOrder={!live} />
      <FieldError>Too short</FieldError>
    </TextField>
  ),
  code: (_row, _size, props) => `<TextField${flagsOf(props)}><TextArea /></TextField>`,
});

export const fieldErrorAxes = axesOf({
  states: [REST, INVALID],
  cell: 24,
  draw: (_row, _size, props) => (
    <TextField aria-label="Email" defaultValue="ada@" {...props}>
      <Input excludeFromTabOrder />
      <FieldError>Not an email address</FieldError>
    </TextField>
  ),
  code: (_row, _size, props) => `<TextField${flagsOf(props)}><FieldError /></TextField>`,
});

export const labelAxes = axesOf({
  states: [REST, DISABLED, INVALID],
  cell: 24,
  draw: (_row, _size, props) => (
    <TextField {...props}>
      <Label>Email</Label>
      <Input excludeFromTabOrder />
    </TextField>
  ),
  code: (_row, _size, props) => `<TextField${flagsOf(props)}><Label>Email</Label></TextField>`,
});

export const colorFieldAxes = axesOf({
  states: EDITABLE,
  cell: 22,
  draw: (_row, _size, props) => (
    <ColorPicker defaultValue="#e5484d">
      <ColorField aria-label="Accent" {...props}>
        <Group>
          <ColorSwatch />
          <Input excludeFromTabOrder />
        </Group>
        <FieldError />
      </ColorField>
    </ColorPicker>
  ),
  code: (_row, _size, props) => `<ColorField${flagsOf(props)}>…</ColorField>`,
});

export const colorPickerAxes = axesOf({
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
  code: () => "<ColorPicker>…</ColorPicker>",
});

export const colorAreaAxes = axesOf({
  states: [REST, DISABLED],
  cell: 24,
  draw: (_row, _size, props) => (
    <ColorArea
      aria-label="Saturation and brightness"
      defaultValue="hsb(210, 70%, 80%)"
      colorSpace="hsb"
      xChannel="saturation"
      yChannel="brightness"
      {...props}
    >
      <ColorThumb />
    </ColorArea>
  ),
  code: (_row, _size, props) => `<ColorArea${flagsOf(props)}><ColorThumb /></ColorArea>`,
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
  states: [REST, DISABLED],
  cell: 24,
  draw: (row, _size, props) => (
    <ColorSlider
      aria-label={row}
      channel={row === "saturation" || row === "lightness" || row === "alpha" ? row : "hue"}
      defaultValue="hsla(210, 80%, 50%, 0.6)"
      className="flex flex-col w-[18ch]"
      {...props}
    >
      <SliderTrack>
        <ColorThumb />
      </SliderTrack>
    </ColorSlider>
  ),
  code: (row, _size, props) => `<ColorSlider channel="${row}"${flagsOf(props)}>…</ColorSlider>`,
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
  states: [REST, DISABLED],
  cell: 24,
  draw: (_row, _size, props) => (
    <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c">
      <ColorSwatchPickerItem color="#e5484d" {...props} />
      <ColorSwatchPickerItem color="#30a46c" />
    </ColorSwatchPicker>
  ),
  code: (_row, _size, props) => `<ColorSwatchPickerItem color="#e5484d"${flagsOf(props)} />`,
});

const orientations = every<"horizontal" | "vertical">()({
  horizontal: "Horizontal",
  vertical: "Vertical",
});

export const sliderAxes = axesOf({
  rowName: "Orientation",
  rows: orientations,
  states: [REST, DISABLED],
  cell: 24,
  draw: (row, _size, props) => (
    <Slider
      aria-label="Volume"
      orientation={row === "vertical" ? "vertical" : "horizontal"}
      defaultValue={40}
      className={row === "vertical" ? "flex flex-col h-[6lh]" : "flex flex-col w-[20ch]"}
      {...props}
    >
      <SliderTrack>
        <SliderThumb />
      </SliderTrack>
    </Slider>
  ),
  code: (row, _size, props) => `<Slider orientation="${row}"${flagsOf(props)}>…</Slider>`,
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
