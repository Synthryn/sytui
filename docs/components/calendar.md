# Calendar

<!-- Generated from calendar.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Date and time. To see it live, run `npm run showcase` and open **Calendar**.

A month of days to pick one from, with previous and next buttons, a heading and a grid of cells. Dates, weekday names and the first day of the week follow the locale and its calendar system.

## Example

```tsx
const Demo = () => (
  <Calendar
    aria-label="Appointment"
    defaultValue={new CalendarDate(2026, 6, 10)}
    className="flex flex-col gap-1 w-fit"
  >
    <div className="flex">
      <Button slot="previous">{"<"}</Button>
      <div className="flex flex-1 justify-center">
        <Heading className="font-bold" />
      </div>
      <Button slot="next">{">"}</Button>
    </div>
    <CalendarGrid>
      <CalendarGridHeader>
        {(day: string) => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
      </CalendarGridHeader>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);
```

### Unavailable dates, a range limit and an invalid selection

```tsx
const UnavailableDatesARangeLimitAndAnInvalidSelection = () => (
  <Calendar
    aria-label="Delivery"
    defaultValue={new CalendarDate(2026, 6, 13)}
    minValue={new CalendarDate(2026, 6, 3)}
    maxValue={new CalendarDate(2026, 6, 24)}
    isDateUnavailable={weekends}
  >
    <Heading />
    <CalendarGrid>
      <CalendarGridHeader>
        {(day: string) => <CalendarHeaderCell>{day}</CalendarHeaderCell>}
      </CalendarGridHeader>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);
```

### Today

```tsx
const TodayExample = () => (
  <Calendar aria-label="Today">
    <Heading />
    <CalendarGrid>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <Calendar aria-label="Locked" isDisabled defaultValue={new CalendarDate(2026, 6, 10)}>
    <CalendarGrid>
      <CalendarGridBody>{(date: CalendarDate) => <CalendarCell date={date} />}</CalendarGridBody>
    </CalendarGrid>
  </Calendar>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `DateValue \| null` |  | The selected date (controlled). |
| `defaultValue` | `DateValue \| null` |  | The initial selected date (uncontrolled). |
| `onChange` | `(value: DateValue) => void` |  | Called with the date the user selects, of the same type as the value. |
| `minValue` | `DateValue` |  | The earliest date that can be selected. |
| `maxValue` | `DateValue` |  | The latest date that can be selected. |
| `isDateUnavailable` | `(date: DateValue) => boolean` |  | Marks a date unavailable: it can be focused but not selected. |
| `isDisabled` | `boolean` | `false` | Disables every cell and both buttons. |
| `isReadOnly` | `boolean` | `false` | Shows the selection but refuses changes. |
| `isInvalid` | `boolean` |  | Marks the selection invalid; an unavailable or out-of-range value is invalid by itself. |
| `autoFocus` | `boolean` | `false` | Focuses the focused date when the calendar mounts. |
| `focusedValue` | `DateValue` |  | The date that holds the focus (controlled). |
| `defaultFocusedValue` | `DateValue` |  | The date focused first; defaults to the selection, then today. |
| `onFocusChange` | `(date: CalendarDate) => void` |  | Called when the focused date changes. |
| `visibleDuration` | `DateDuration` | `{ months: 1 }` | How much shows at once; a second month needs a CalendarGrid with offset. |
| `pageBehavior` | `"single" \| "visible"` | `"visible"` | Whether paging moves by the whole visible duration or by one month. |
| `firstDayOfWeek` | `"sun" \| "mon" \| "tue" \| "wed" \| "thu" \| "fri" \| "sat"` |  | The day that starts the week; defaults to the locale's. |
| `selectionAlignment` | `"start" \| "center" \| "end"` | `"center"` | Where the selection sits among the visible months when the calendar mounts. |
| `aria-label` | `string` |  | Names the calendar. |
| `aria-labelledby` | `string` |  | Id of the element naming it. |
| `aria-describedby` | `string` |  | Id of an element describing the calendar. |
| `slot` | `string \| null` |  | Names the slot of CalendarContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"flex-col"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Buttons in the previous and next slots, a Heading and one CalendarGrid per visible month. |
| `ref` | `Ref<DirectHandle>` |  | The calendar's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isDisabled` | `boolean` | The calendar is disabled. |
| `isInvalid` | `boolean` | The selection is invalid. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-disabled` | Present on the calendar while disabled. |
| `data-invalid` | Present on the calendar while its selection is invalid. |
| `data-selected` | On a CalendarCell: the date is selected. |
| `data-today` | On a CalendarCell: the date is today. |
| `data-outside-month` | On a CalendarCell: the date belongs to the previous or next month. |
| `data-unavailable` | On a CalendarCell: isDateUnavailable marks the date. |
| `data-focused` | On a CalendarCell: the cell holds focus. |
| `data-focus-visible` | On a CalendarCell: focus came from the keyboard. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Enters the grid on the focused date and leaves it from there. |
| ArrowLeft / ArrowRight | Moves focus one day (reversed in right-to-left locales). |
| ArrowUp / ArrowDown | Moves focus one week. |
| PageUp / PageDown | Moves focus one month. |
| Shift+PageUp / Shift+PageDown | Moves focus one year. |
| Home / End | Moves focus to the first or last day of the week. |
| Enter / Space | Selects the focused date. |

## Accessibility

- Role: group
- Accessible name: aria-label or aria-labelledby
- States: disabled
- The grid is a grid named by the label and the visible months; its weeks are rows, the weekday names columnheaders and the days gridcells named by the full date.
- A gridcell publishes selected and disabled; an unavailable date is disabled but focusable.
- The Buttons in the previous and next slots are named Previous and Next.
