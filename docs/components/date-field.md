# DateField

<!-- Generated from date-field.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Date and time. To see it live, run `npm run showcase` and open **DateField**.

A date, and optionally a time, typed in segments in the order of the locale. Digits fill a segment and move on, and the arrow keys step it.

## Example

```tsx
const Demo = () => (
  <DateField
    defaultValue={new CalendarDate(2026, 6, 10)}
    maxValue={new CalendarDate(2026, 12, 31)}
    className="flex flex-col gap-1"
  >
    <Label>Birthday</Label>
    <DateInput />
    <Text slot="description">Type digits, or step with the arrow keys</Text>
    <FieldError />
  </DateField>
);
```

### Date and time, 24 hours

```tsx
const DateAndTime24Hours = () => (
  <DateField
    aria-label="Date"
    defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}
    hourCycle={24}
  >
    <DateInput />
  </DateField>
);
```

### Empty, with placeholders

```tsx
const EmptyWithPlaceholders = () => (
  <DateField aria-label="Date">
    <DateInput />
  </DateField>
);
```

### Invalid and disabled

```tsx
const InvalidAndDisabled = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <DateInput />
  </DateField>
);
```

### Read only and required

```tsx
const ReadOnlyAndRequired = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly isRequired>
    <DateInput />
  </DateField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `DateValue \| null` |  | The date (controlled). |
| `defaultValue` | `DateValue \| null` |  | The initial date (uncontrolled). |
| `onChange` | `(value: DateValue \| null) => void` |  | Called with the date, of the type of the value, once every segment is filled. |
| `minValue` | `DateValue` |  | The earliest valid date. |
| `maxValue` | `DateValue` |  | The latest valid date. |
| `isDateUnavailable` | `(date: DateValue) => boolean` |  | Marks dates that cannot be chosen; an unavailable value is invalid. |
| `placeholderValue` | `DateValue` |  | The date an unfilled segment starts from when stepped. |
| `granularity` | `"day" \| "hour" \| "minute" \| "second"` |  | The smallest unit shown; a value with a time defaults to minutes. |
| `hourCycle` | `12 \| 24` |  | Overrides the locale's 12 or 24 hour clock. |
| `hideTimeZone` | `boolean` | `false` | Hides the time zone of a zoned value. |
| `shouldForceLeadingZeros` | `boolean` |  | Pads single-digit segments with a zero. |
| `isDisabled` | `boolean` | `false` | Blocks editing and focus. |
| `isReadOnly` | `boolean` | `false` | Keeps the segments focusable but not editable. |
| `isRequired` | `boolean` | `false` | Marks the field required (data-required); with native validation an empty value is invalid (valueMissing) and blocks a Form submit. |
| `isInvalid` | `boolean` |  | Forces the invalid state; a defined value takes over from validate and the limits. |
| `validate` | `(value: DateValue) => string \| string[] \| true \| null \| undefined` |  | Returns an error message for a value that is not acceptable. |
| `validationBehavior` | `"native" \| "aria"` | `"native" (or the Form's)` | "native" holds an error back until the user leaves the field or the form submits, and blocks the submit; "aria" shows it live and never blocks. |
| `name` | `string` |  | The key of the date (ISO text) in the Form's data and of its server errors. |
| `autoFocus` | `boolean` |  | Focuses the first segment on mount. |
| `slot` | `string \| null` |  | Names the slot of DateFieldContext to read. |
| `id` | `string` |  | Element id. |
| `aria-label` | `string` |  | Names the group. |
| `aria-labelledby` | `string` |  | Id of an element naming the group. |
| `aria-describedby` | `string` |  | Id of an element describing the group. |
| `className` | `string \| (values) => string` | `flex-col` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, DateInput, a Text slot="description" and FieldError. |
| `ref` | `Ref<DirectHandle>` |  | The group's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isFocusWithin` | `boolean` | A segment has focus. |
| `isDisabled` | `boolean` | The field is disabled. |
| `isReadOnly` | `boolean` | The field is read only. |
| `isRequired` | `boolean` | The field is required. |
| `isInvalid` | `boolean` | The value is invalid. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-focus-within` | Present while a segment has focus. |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |
| `data-required` | Present while required. |
| `data-invalid` | Present while invalid. |

## Keyboard

| Key | Action |
| --- | --- |
| 0-9 | Fills the segment; moves on when no further digit could be typed. |
| Up / Down | Steps the segment, wrapping at its ends. |
| PageUp / PageDown | Steps the segment by more (a year by 5, a minute by 15). |
| Home / End | Sets the segment to its smallest or largest value. |
| Backspace / Delete | Removes the last digit; clears an era or AM/PM. |
| a / p | Picks AM or PM (the first letter of an era picks it). |
| Left / Right | Moves between segments (reversed in a right-to-left locale). |
| Tab | Moves to the next segment, then out of the field. |

## Accessibility

- Role: group
- Accessible name: Label, aria-label or aria-labelledby; the segments are named Month, Day, Year...
- States: spinbutton per segment: value, min, max, readonly, invalid
- A segment says "Empty" while it has no value, and a month is spoken by name.
- Separators are hidden from assistive technology.

## Anatomy

- `DateInput`: The row of segments of a DateField or TimeField. It calls children once per segment, in the order of the locale, and fills unset segments with their placeholders when focus leaves it.
- `DateSegment`: One part of a date or time: a spinbutton for the month, day, year, hour, minute, second, era or AM/PM, plain text for a separator. Digits fill it and move on; the arrow keys step it.

## DateInput

The row of segments of a DateField or TimeField. It calls children once per segment, in the order of the locale, and fills unset segments with their placeholders when focus leaves it.

### Example

```tsx
const Demo = () => (
  <DateField aria-label="Meeting" defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}>
    <DateInput className="flex border border-border px-1 data-[focus-within]:border-ring">
      {(segment) => <DateSegment segment={segment} />}
    </DateInput>
  </DateField>
);
```

#### Only the editable segments

```tsx
const OnlyTheEditableSegments = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput>
      {(segment) => (segment.isEditable ? <DateSegment segment={segment} /> : null)}
    </DateInput>
  </DateField>
);
```

#### Invalid and disabled

```tsx
const InvalidAndDisabled = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <DateInput />
  </DateField>
);
```

#### Read only

```tsx
const ReadOnly = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly>
    <DateInput />
  </DateField>
);
```

#### Small

```tsx
const SmallExample = () => (
  <DateField aria-label="Day" defaultValue={new CalendarDate(2026, 6, 10)}>
    <DateInput size="sm" />
  </DateField>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `children` | `(segment: DateSegment) => ReactNode` | `a DateSegment per segment` | Maps each segment to the element that shows it. |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | Medium is three rows tall with the segments on the middle row; large is five; small is one row, for a field in a table cell or a toolbar. |
| `className` | `string \| (values) => string` | `rounded box, focus-within and invalid ringed` | Replaces the default utilities; the row is reversed in a right-to-left locale. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `slot` | `string \| null` |  | Names the slot of DateInputContext to read. |
| `ref` | `Ref<DirectHandle>` |  | The row's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the input. |
| `isFocusWithin` | `boolean` | A segment has focus. |
| `isDisabled` | `boolean` | The field is disabled. |
| `isReadOnly` | `boolean` | The field is read only. |
| `isInvalid` | `boolean` | The value is invalid. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over it. |
| `data-focus-within` | Present while a segment has focus. |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |
| `data-invalid` | Present while invalid. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves to the next segment, then out of the field. |
| Left / Right | Moves between segments. |

### Accessibility

- Role: none
- Accessible name: Named by the enclosing group
- The segments are the spinbuttons; DateInput only lays them out.

## DateSegment

One part of a date or time: a spinbutton for the month, day, year, hour, minute, second, era or AM/PM, plain text for a separator. Digits fill it and move on; the arrow keys step it.

### Example

```tsx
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
```

#### Placeholders

```tsx
const PlaceholdersExample = () => (
  <DateField aria-label="Date">
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
```

#### Time with AM/PM

```tsx
const TimeWithAMPM = () => (
  <DateField
    aria-label="Date"
    defaultValue={new CalendarDateTime(2026, 6, 10, 14, 30)}
    hourCycle={12}
  >
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
```

#### Invalid and disabled

```tsx
const InvalidAndDisabled = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isInvalid isDisabled>
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
```

#### Read only

```tsx
const ReadOnly = () => (
  <DateField aria-label="Date" defaultValue={new CalendarDate(2026, 6, 10)} isReadOnly>
    <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
  </DateField>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `segment` | `DateSegment` |  | One of the segments DateInput passes to its children. |
| `className` | `string \| (values) => string` | `placeholder, focus and invalid tinted` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` | `the segment's text` | Replaces the text the segment shows. |
| `ref` | `Ref<DirectHandle>` |  | The segment's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `type` | `"era" \| "year" \| "month" \| "day" \| "hour" \| "minute" \| "second" \| "dayPeriod" \| "literal"` | What the segment stands for. |
| `text` | `string` | The value, or the placeholder while unfilled. |
| `isPlaceholder` | `boolean` | The segment has no value yet. |
| `isHovered` | `boolean` | The pointer is over the segment. |
| `isFocused` | `boolean` | The segment has focus. |
| `isFocusVisible` | `boolean` | The segment has focus by keyboard. |
| `isDisabled` | `boolean` | The field is disabled. |
| `isReadOnly` | `boolean` | The segment cannot be edited. |
| `isInvalid` | `boolean` | The value is invalid. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-type` | The segment type: month, day, year, literal... |
| `data-placeholder` | Present, true, while the segment has no value. |
| `data-hovered` | Present while the pointer is over it. |
| `data-focused` | Present while focused. |
| `data-focus-visible` | Present while focused by keyboard. |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |
| `data-invalid` | Present while invalid. |

### Keyboard

| Key | Action |
| --- | --- |
| 0-9 | Fills the segment; moves on when no further digit could be typed. |
| Up / Down | Steps the segment, wrapping at its ends. |
| PageUp / PageDown | Steps by more (a year by 5, a minute by 15). |
| Home / End | Sets the smallest or largest value. |
| Backspace / Delete | Removes the last digit; clears an era or AM/PM. |
| a / p | Picks AM or PM; the first letter of an era picks it. |
| Left / Right | Moves between segments. |

### Accessibility

- Role: spinbutton
- Accessible name: The segment type (Month, Day, Year, Hour, Minute, AM/PM...), in the locale
- States: value (aria-valuenow, min, max, text), readonly, invalid, disabled
- Value text is "Empty" while unfilled, the month by name, the hour with its AM/PM.
- A literal separator is hidden from assistive technology.
