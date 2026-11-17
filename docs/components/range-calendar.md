# RangeCalendar

<!-- Generated from range-calendar.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Date and time. To see it live, run `npm run showcase` and open **RangeCalendar**.

A calendar that selects a span of dates: the first press anchors the range and the second ends it, with the days in between shown while the focus or the pointer moves. It is built from the same parts as Calendar.

## Example

```tsx
const Demo = () => (
  <RangeCalendar
    aria-label="Stay"
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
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
  </RangeCalendar>
);
```

### Unavailable dates and a range limit

```tsx
const UnavailableDatesAndARangeLimit = () => (
  <RangeCalendar
    aria-label="Delivery"
    defaultValue={{
      start: new CalendarDate(2026, 6, 12),
      end: new CalendarDate(2026, 6, 16),
    }}
    minValue={new CalendarDate(2026, 6, 3)}
    maxValue={new CalendarDate(2026, 6, 24)}
    isDateUnavailable={weekends}
  >
    <Heading />
    {body}
  </RangeCalendar>
);
```

### Today

```tsx
const TodayExample = () => (
  <RangeCalendar aria-label="Today">
    <Heading />
    {body}
  </RangeCalendar>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <RangeCalendar
    aria-label="Locked"
    isDisabled
    defaultValue={{ start: new CalendarDate(2026, 6, 8), end: new CalendarDate(2026, 6, 12) }}
  >
    {body}
  </RangeCalendar>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `{ start: DateValue; end: DateValue } \| null` |  | The selected range (controlled). |
| `defaultValue` | `{ start: DateValue; end: DateValue } \| null` |  | The initial selected range (uncontrolled). |
| `onChange` | `(value: { start: DateValue; end: DateValue }) => void` |  | Called with the range the user completes, of the same type as the value. |
| `minValue` | `DateValue` |  | The earliest date that can be selected. |
| `maxValue` | `DateValue` |  | The latest date that can be selected. |
| `isDateUnavailable` | `(date: DateValue) => boolean` |  | Marks a date unavailable: it can be focused but not selected. |
| `allowsNonContiguousRanges` | `boolean` | `false` | Lets a range span unavailable dates; without it the range stops before one. |
| `isDisabled` | `boolean` | `false` | Disables every cell and both buttons. |
| `isReadOnly` | `boolean` | `false` | Shows the selection but refuses changes. |
| `isInvalid` | `boolean` |  | Marks the selection invalid; a range with an unavailable or out-of-limit date is invalid by itself. |
| `autoFocus` | `boolean` | `false` | Focuses the focused date when the calendar mounts. |
| `focusedValue` | `DateValue` |  | The date that holds the focus (controlled). |
| `defaultFocusedValue` | `DateValue` |  | The date focused first; defaults to the start of the selection, then today. |
| `onFocusChange` | `(date: CalendarDate) => void` |  | Called when the focused date changes. |
| `visibleDuration` | `DateDuration` | `{ months: 1 }` | How much shows at once; a second month needs a CalendarGrid with offset. |
| `pageBehavior` | `"single" \| "visible"` | `"visible"` | Whether paging moves by the whole visible duration or by one month. |
| `firstDayOfWeek` | `"sun" \| "mon" \| "tue" \| "wed" \| "thu" \| "fri" \| "sat"` |  | The day that starts the week; defaults to the locale's. |
| `selectionAlignment` | `"start" \| "center" \| "end"` | `"center"` | Where the selection sits among the visible months when the calendar mounts. |
| `aria-label` | `string` |  | Names the calendar. |
| `aria-labelledby` | `string` |  | Id of the element naming it. |
| `aria-describedby` | `string` |  | Id of an element describing the calendar. |
| `slot` | `string \| null` |  | Names the slot of RangeCalendarContext to read. |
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
| `data-selected` | On a CalendarCell: the date is inside the selected range. |
| `data-selection-start` | On a CalendarCell: the date starts the selected range. |
| `data-selection-end` | On a CalendarCell: the date ends the selected range. |
| `data-band-start` | On a CalendarCell: the first day of a range of several days (its right edge is square). |
| `data-band-middle` | On a CalendarCell: a day strictly inside the range (square, tinted as one band). |
| `data-band-end` | On a CalendarCell: the last day of a range of several days (its left edge is square). |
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
| Enter / Space | Anchors the range on the focused date, then ends it there. |
| Escape | Drops the anchor and keeps the previous range. |

## Accessibility

- Role: group
- Accessible name: aria-label or aria-labelledby
- States: disabled
- The grid is a grid named by the label and the visible months; its weeks are rows, the weekday names columnheaders and the days gridcells named by the full date.
- A gridcell publishes selected and disabled; every date of the range is selected and an unavailable date is disabled but focusable.
- The Buttons in the previous and next slots are named Previous and Next, in the language of the locale.
