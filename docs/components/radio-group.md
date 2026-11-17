# RadioGroup

<!-- Generated from radio-group.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **RadioGroup**.

Owns which of its radios is selected and is one Tab stop. The arrow keys move focus and selection between the radios and wrap.

## Example

```tsx
const Demo = () => (
  <RadioGroup defaultValue="dark">
    <Label>Theme</Label>
    <Radio value="light">Light</Radio>
    <Radio value="dark">Dark</Radio>
    <Radio value="system">System</Radio>
  </RadioGroup>
);
```

### Horizontal

```tsx
const Horizontal = () => (
  <RadioGroup aria-label="Size" orientation="horizontal" defaultValue="m">
    <Radio value="s">S</Radio>
    <Radio value="m">M</Radio>
    <Radio value="l">L</Radio>
  </RadioGroup>
);
```

### Disabled and invalid

```tsx
const DisabledAndInvalid = () => (
  <RadioGroup aria-label="Plan" isDisabled isInvalid>
    <Radio value="free">Free</Radio>
    <Radio value="pro">Pro</Radio>
  </RadioGroup>
);
```

### Read only and required

```tsx
const ReadOnlyAndRequired = () => (
  <RadioGroup aria-label="Tier" isReadOnly isRequired defaultValue="a">
    <Radio value="a">Alpha</Radio>
    <Radio value="b">Beta</Radio>
  </RadioGroup>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `value` | `string \| null` |  | The controlled selected value; pair it with onChange. |
| `defaultValue` | `string \| null` | `null` | The initially selected value of an uncontrolled group. |
| `onChange` | `(value: string) => void` |  | Called with the value of the radio that became selected. |
| `orientation` | `"horizontal" \| "vertical"` | `"vertical"` | Lays the radios out in a row or a column; every arrow key moves either way. |
| `isDisabled` | `boolean` | `false` | Disables every radio inside. |
| `isReadOnly` | `boolean` | `false` | Keeps the radios focusable but unchangeable. |
| `isRequired` | `boolean` | `false` | Marks the group required for styling. |
| `isInvalid` | `boolean` | `false` | Marks the group invalid; a FieldError inside renders. |
| `aria-label` | `string` |  | Names the group without a Label. |
| `aria-labelledby` | `string` |  | Id of the element naming the group. |
| `aria-describedby` | `string` |  | Id of the element describing the group. |
| `slot` | `string \| null` |  | Names the slot of RadioGroupContext to read. |
| `className` | `string \| (values) => string` | `"flex flex-col w-fit"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The Label, the Radios, a description and a FieldError. |
| `ref` | `Ref<DirectHandle>` |  | The group's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | The layout. |
| `isDisabled` | `boolean` | The group is disabled. |
| `isReadOnly` | `boolean` | The group is read only. |
| `isRequired` | `boolean` | The group is required. |
| `isInvalid` | `boolean` | The group is invalid. |
| `isFocusWithin` | `boolean` | A radio inside holds focus. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-orientation` | horizontal or vertical. |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |
| `data-required` | Present while required. |
| `data-invalid` | Present while invalid. |
| `data-focus-within` | Present while a radio inside holds focus. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Enters the group at the selected radio, or the first when none is selected. |
| ArrowDown / ArrowRight | Selects the next radio, wrapping. |
| ArrowUp / ArrowLeft | Selects the previous radio, wrapping. |
| Space | Selects the focused radio. |

## Accessibility

- Role: radiogroup
- Accessible name: its Label, else aria-label
- States: disabled, orientation
- A group with neither a Label nor aria-label is not published.
- The group publishes its `orientation` (vertical by default).
- Disabled radios are skipped by Tab and the arrow keys.

## Anatomy

- `Radio`: One choice of a RadioGroup, selected by Space or a click. It is a Tab stop only while selected, or while no radio is.

## Radio

One choice of a RadioGroup, selected by Space or a click. It is a Tab stop only while selected, or while no radio is.

### Example

```tsx
const Demo = () => (
  <RadioGroup aria-label="Plan" defaultValue="pro">
    <Radio value="free">Free</Radio>
    <Radio value="pro">Pro</Radio>
    <Radio value="team" isDisabled>
      Team
    </Radio>
  </RadioGroup>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `value` | `string` |  | What the group's value becomes when this radio is selected. |
| `isDisabled` | `boolean` | `false` | Leaves the Tab order and the arrow-key walk, and ignores input. |
| `glyphs` | `"unicode" \| "ascii"` | `"unicode"` | Which default glyphs draw the radio. |
| `autoFocus` | `boolean` |  | Takes focus when it mounts. |
| `excludeFromTabOrder` | `boolean` |  | Keeps it focusable by ref but off the Tab walk. |
| `onPress` | `(event: PressEvent) => void` |  | Also onPressStart, onPressEnd and onPressChange; onHoverStart, onHoverEnd, onHoverChange; onFocus, onBlur, onFocusChange; onKeyDown, onKeyUp. |
| `aria-label` | `string` |  | Names the radio when its content is not plain text. |
| `aria-labelledby` | `string` |  | Id of the element naming the radio. |
| `aria-describedby` | `string` |  | Id of the element describing the radio. |
| `slot` | `string \| null` |  | Names the slot of RadioContext to read. |
| `className` | `string \| (values) => string` | `"flex flex-row gap-1 ..."` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The label after the default glyph, or a function that draws the whole content (give it aria-label). |
| `ref` | `Ref<DirectHandle>` |  | The radio's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isSelected` | `boolean` | The radio is selected. |
| `isHovered` | `boolean` | The pointer is over the radio. |
| `isPressed` | `boolean` | A mouse button is held on it (data-pressed). |
| `isFocused` | `boolean` | It holds focus. |
| `isFocusVisible` | `boolean` | It holds focus by keyboard. |
| `isDisabled` | `boolean` | It is disabled. |
| `isReadOnly` | `boolean` | Its group is read only. |
| `isInvalid` | `boolean` | Its group is invalid. |
| `isRequired` | `boolean` | Its group is required. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-selected` | Present while selected. |
| `data-hovered` | Present while the pointer is over it. |
| `data-focused` | Present while it holds focus. |
| `data-focus-visible` | Present while it holds focus by keyboard. |
| `data-disabled` | Present while disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Space | Selects the radio. |
| Arrow keys | Select the neighbouring radio of the group, wrapping. |

### Accessibility

- Role: radio
- Accessible name: its label text, else aria-label
- States: checked, disabled
- Enter does not select, as in React Aria.
- A Radio outside a RadioGroup throws.
- Read-only, invalid and required come from the group and are styling states only.
