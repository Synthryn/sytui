# DatePicker

<!-- Generated from date-picker.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Date and time. To see it live, run `npm run showcase` and open **DatePicker**.

A date, and optionally a time, typed in segments or picked from a calendar popover. Alt+ArrowDown opens it; Escape closes it.

## Example

```tsx
const Demo = () => (
  <DatePicker defaultValue={new CalendarDate(2026, 6, 10)} className="flex flex-col gap-1">
    <Label>Appointment</Label>
    <Group>
      <DateInput />
      <Button>▼</Button>
    </Group>
    <Text slot="description">Alt+ArrowDown opens the calendar</Text>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar>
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
        </Calendar>
      </Dialog>
    </Popover>
  </DatePicker>
);
```

### With a time

```tsx
const WithATime = () => (
  <DatePicker
    aria-label="Date"
    defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}
    hourCycle={24}
  >
    <Group>
      <DateInput />
      <Button>▼</Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar>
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
```

### Invalid and disabled

```tsx
const InvalidAndDisabled = () => (
  <DatePicker aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <Group>
      <DateInput />
      <Button>▼</Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar>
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
```

### Read only and required

```tsx
const ReadOnlyAndRequired = () => (
  <DatePicker aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly isRequired>
    <Group>
      <DateInput />
      <Button>▼</Button>
    </Group>
    <FieldError />
    <Popover>
      <Dialog>
        <Calendar>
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
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `DateValue \| null` |  | The date (controlled). |
| `defaultValue` | `DateValue \| null` |  | The initial date. |
| `onChange` | `(value: DateValue \| null) => void` |  | Called when a date is chosen or every segment is filled. |
| `minValue` | `DateValue` |  | The earliest valid date. |
| `maxValue` | `DateValue` |  | The latest valid date. |
| `isDateUnavailable` | `(date: DateValue) => boolean` |  | Marks dates that cannot be chosen; an unavailable value is invalid. |
| `granularity` | `"day" \| "hour" \| "minute" \| "second"` |  | The smallest unit shown; a value with a time defaults to minutes. |
| `hourCycle` | `12 \| 24` |  | Overrides the locale's clock. |
| `isOpen` | `boolean` |  | Whether the popover is open (controlled). |
| `defaultOpen` | `boolean` |  | Whether the popover starts open. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when the popover opens or closes. |
| `shouldCloseOnSelect` | `boolean \| (() => boolean)` | `true` | Whether choosing a date closes the popover. |
| `isDisabled` | `boolean` | `false` | Blocks all input. |
| `isReadOnly` | `boolean` | `false` | Keeps the segments focusable but not editable, and the calendar closed. |
| `isRequired` | `boolean` | `false` | Marks the picker required (data-required); with native validation an empty value is invalid (valueMissing) and blocks a Form submit. |
| `isInvalid` | `boolean` |  | Forces the invalid state. |
| `validate` | `(value: DateValue) => string \| string[] \| true \| null \| undefined` |  | Returns an error message for a value that is not acceptable. |
| `validationBehavior` | `"native" \| "aria"` | `"native" (or the Form's)` | "native" holds an error back until a date is chosen, the user leaves the picker or the form submits, and blocks the submit; "aria" shows it live. |
| `name` | `string` |  | The key of the date (ISO text) in the Form's data and of its server errors. |
| `autoFocus` | `boolean` |  | Focuses the first segment on mount. |
| `slot` | `string \| null` |  | Names the slot of DatePickerContext. |
| `id` | `string` |  | Element id. |
| `aria-label` | `string` |  | Names the group. |
| `aria-labelledby` | `string` |  | Id of an element naming the group. |
| `aria-describedby` | `string` |  | Id of an element describing the group. |
| `className` | `string \| (values) => string` | `flex-col` | Replaces the default utilities. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, a Group with a DateInput and a Button, Text slot="description", FieldError and a Popover holding a Dialog and a Calendar. |
| `ref` | `Ref<DirectHandle>` |  | The picker's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isFocusWithin` | `boolean` | A part of the picker has focus. |
| `isDisabled` | `boolean` | The picker is disabled. |
| `isReadOnly` | `boolean` | The picker is read only. |
| `isRequired` | `boolean` | The picker is required. |
| `isInvalid` | `boolean` | The value is invalid. |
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
| Escape | Closes the popover; focus returns to the segment or button. |
| Enter / Space on a date | Chooses the date, commits it and closes. |
| 0-9, Up / Down, Left / Right | Edit and move between segments. |

## Accessibility

- Role: group
- Accessible name: Label, aria-label or aria-labelledby; the button is named Calendar plus the group's name
- States: button: expanded, dialog named by the button and the label
- The popover is a dialog; a chosen date is committed with the time of the value, or a placeholder time.
