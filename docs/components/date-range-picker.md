# DateRangePicker

<!-- Generated from date-range-picker.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Date and time. To see it live, run `npm run showcase` and open **DateRangePicker**.

A span of dates typed in a start and an end input or chosen from a range calendar popover. The button, Alt+ArrowDown and Alt+ArrowUp open it, the second date chosen commits the range and closes it.

## Example

```tsx
const Demo = () => (
  <DateRangePicker
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
    className="flex flex-col gap-1"
  >
    <Label>Stay</Label>
    <Group>
      <DateInput slot="start" />
      <span>–</span>
      <DateInput slot="end" />
      <Button>▼</Button>
    </Group>
    <Text slot="description">Pick the first and the last night</Text>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar>
          <div className="flex gap-4">
            <Button slot="previous">{"<"}</Button>
            <Heading />
            <Button slot="next">{">"}</Button>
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
```

### Invalid and disabled

```tsx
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
      <Button>▼</Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar>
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
```

### Read only and required

```tsx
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
      <Button>▼</Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <RangeCalendar>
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
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `{ start, end } \| null` |  | The range (controlled). |
| `defaultValue` | `{ start, end } \| null` |  | The initial range. |
| `onChange` | `(value: { start, end } \| null) => void` |  | Called once both dates are set. |
| `minValue` | `DateValue` |  | The earliest valid date. |
| `maxValue` | `DateValue` |  | The latest valid date. |
| `isDateUnavailable` | `(date: DateValue, anchor: CalendarDate \| null) => boolean` |  | Marks dates that cannot be chosen. |
| `allowsNonContiguousRanges` | `boolean` |  | Lets a range contain unavailable dates. |
| `granularity` | `"day" \| "hour" \| "minute" \| "second"` |  | The smallest unit shown. |
| `isOpen` | `boolean` |  | Whether the popover is open (controlled). |
| `defaultOpen` | `boolean` |  | Whether the popover starts open. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when the popover opens or closes. |
| `isDisabled` | `boolean` | `false` | Blocks all input. |
| `isReadOnly` | `boolean` | `false` | Keeps the segments focusable but not editable, and the calendar closed. |
| `isRequired` | `boolean` | `false` | Marks the picker required (data-required); with native validation an empty value is invalid (valueMissing) and blocks a Form submit. |
| `isInvalid` | `boolean` |  | Forces the invalid state. |
| `validate` | `(value: { start, end }) => string \| string[] \| true \| null \| undefined` |  | Returns an error message for a range that is not acceptable. |
| `validationBehavior` | `"native" \| "aria"` | `"native" (or the Form's)` | "native" holds an error back until the user commits; "aria" shows it live. |
| `startName` | `string` |  | The key of the start date (ISO text) in the Form's data and of its server errors. |
| `endName` | `string` |  | The key of the end date (ISO text) in the Form's data and of its server errors. |
| `autoFocus` | `boolean` |  | Focuses the first segment on mount. |
| `slot` | `string \| null` |  | Names the slot of DateRangePickerContext. |
| `id` | `string` |  | Element id. |
| `aria-label` | `string` |  | Names the group. |
| `className` | `string \| (values) => string` | `flex-col` | Replaces the default utilities. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, a Group with two DateInputs (slot="start" and slot="end") and a Button, description, FieldError and a Popover holding a Dialog and a RangeCalendar. |
| `ref` | `Ref<DirectHandle>` |  | The picker's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isFocusWithin` | `boolean` | A part of the picker has focus. |
| `isDisabled` | `boolean` | The picker is disabled. |
| `isReadOnly` | `boolean` | The picker is read only. |
| `isRequired` | `boolean` | The picker is required. |
| `isInvalid` | `boolean` | The range is invalid. |
| `isOpen` | `boolean` | The calendar popover is open. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-focus-within` | Present while a part has focus. |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |
| `data-required` | Present while required. |
| `data-invalid` | Present while invalid. |
| `data-state` | "open" while the popover is open. |

## Keyboard

| Key | Action |
| --- | --- |
| Alt+ArrowDown / Alt+ArrowUp | Opens the calendar popover. |
| Escape | Closes the popover; focus returns to where it was. |
| Enter on a date | Anchors the range, then ends it, commits and closes. |
| Left / Right | Moves between segments, across the start and end inputs. |

## Accessibility

- Role: group
- Accessible name: Label, aria-label or aria-labelledby; the inputs are named Start Date and End Date
- States: button: expanded, dialog named by the button and the label
- Each input is a group; the popover is a dialog.
