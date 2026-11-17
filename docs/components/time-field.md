# TimeField

<!-- Generated from time-field.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Date and time. To see it live, run `npm run showcase` and open **TimeField**.

A time typed in segments: hour, minute, optionally seconds, and AM/PM on a 12-hour clock. Digits fill a segment and move on, and the arrow keys step it.

## Example

```tsx
const Demo = () => (
  <TimeField defaultValue={new Time(14, 30)} className="flex flex-col gap-1">
    <Label>Alarm</Label>
    <DateInput />
    <Text slot="description">Type digits, then a or p</Text>
    <FieldError />
  </TimeField>
);
```

### With seconds, 24 hours

```tsx
const WithSeconds24Hours = () => (
  <TimeField aria-label="Time" defaultValue={new Time(9, 5, 7)} granularity="second" hourCycle={24}>
    <DateInput />
  </TimeField>
);
```

### Empty, with placeholders

```tsx
const EmptyWithPlaceholders = () => (
  <TimeField aria-label="Time">
    <DateInput />
  </TimeField>
);
```

### Out of range

```tsx
const OutOfRange = () => (
  <TimeField
    aria-label="Time"
    defaultValue={new Time(15)}
    maxValue={new Time(12)}
    validationBehavior="aria"
  >
    <DateInput />
  </TimeField>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <TimeField aria-label="Time" defaultValue={new Time(14, 30)} isDisabled>
    <DateInput />
  </TimeField>
);
```

### Read only and required

```tsx
const ReadOnlyAndRequired = () => (
  <TimeField aria-label="Time" defaultValue={new Time(14, 30)} isReadOnly isRequired>
    <DateInput />
  </TimeField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `TimeValue \| null` |  | The time (controlled). |
| `defaultValue` | `TimeValue \| null` |  | The initial time (uncontrolled). |
| `onChange` | `(value: Time \| null) => void` |  | Called with the time once every segment is filled. |
| `minValue` | `TimeValue` |  | The earliest valid time. |
| `maxValue` | `TimeValue` |  | The latest valid time. |
| `placeholderValue` | `TimeValue` |  | The time an unfilled segment starts from when stepped. |
| `granularity` | `"hour" \| "minute" \| "second"` | `"minute"` | The smallest unit shown. |
| `hourCycle` | `12 \| 24` |  | Overrides the locale's 12 or 24 hour clock. |
| `hideTimeZone` | `boolean` | `false` | Hides the time zone of a zoned value. |
| `shouldForceLeadingZeros` | `boolean` |  | Pads a single-digit hour with a zero. |
| `isDisabled` | `boolean` | `false` | Blocks editing and focus. |
| `isReadOnly` | `boolean` | `false` | Keeps the segments focusable but not editable. |
| `isRequired` | `boolean` | `false` | Marks the field required (data-required); with native validation an empty value is invalid (valueMissing) and blocks a Form submit. |
| `isInvalid` | `boolean` |  | Forces the invalid state. |
| `validate` | `(value: TimeValue) => string \| string[] \| true \| null \| undefined` |  | Returns an error message for a value that is not acceptable. |
| `validationBehavior` | `"native" \| "aria"` | `"native" (or the Form's)` | "native" holds an error back until the user leaves the field or the form submits, and blocks the submit; "aria" shows it live and never blocks. |
| `name` | `string` |  | The key of the time (ISO text, 14:30:00) in the Form's data and of its server errors. |
| `autoFocus` | `boolean` |  | Focuses the first segment on mount. |
| `slot` | `string \| null` |  | Names the slot of TimeFieldContext to read. |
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
| PageUp / PageDown | Steps the hour by 2, the minute and second by 15. |
| Home / End | Sets the segment to its smallest or largest value. |
| Backspace / Delete | Removes the last digit; clears AM/PM. |
| a / p | Picks AM or PM. |
| Left / Right | Moves between segments (reversed in a right-to-left locale). |

## Accessibility

- Role: group
- Accessible name: Label, aria-label or aria-labelledby; the segments are named Hour, Minute, AM/PM
- States: spinbutton per segment: value, min, max, readonly, invalid
- A segment says "Empty" while it has no value.
