# NumberField

<!-- Generated from number-field.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Number. To see it live, run `npm run showcase` and open **NumberField**.

A text field for a number, parsed and formatted by locale, with step buttons and arrow-key stepping. The text commits on blur or Enter.

## Example

```tsx
const Demo = () => (
  <NumberField defaultValue={3} minValue={0} maxValue={10} className="flex flex-col gap-1">
    <Label>Quantity</Label>
    <Group>
      <Button slot="decrement" />
      <Input />
      <Button slot="increment" />
    </Group>
    <Text slot="description">Between 0 and 10</Text>
    <FieldError />
  </NumberField>
);
```

### States

```tsx
const StatesExample = () => (
  <div className="flex flex-col gap-4">
    <NumberField defaultValue={3}>
      <Label>Default</Label>
      <Group>
        <Button slot="decrement" />
        <Input />
        <Button slot="increment" />
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isReadOnly>
      <Label>Read-only</Label>
      <Group>
        <Button slot="decrement" />
        <Input />
        <Button slot="increment" />
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isDisabled>
      <Label>Disabled</Label>
      <Group>
        <Button slot="decrement" />
        <Input />
        <Button slot="increment" />
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isRequired>
      <Label>Required</Label>
      <Group>
        <Button slot="decrement" />
        <Input />
        <Button slot="increment" />
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isInvalid>
      <Label>Invalid</Label>
      <Group>
        <Button slot="decrement" />
        <Input />
        <Button slot="increment" />
      </Group>
    </NumberField>
  </div>
);
```

### Disabled and invalid

```tsx
const DisabledAndInvalid = () => (
  <NumberField defaultValue={1} aria-label="Count" isDisabled isInvalid>
    <Group>
      <Button slot="decrement" />
      <Input />
      <Button slot="increment" />
    </Group>
  </NumberField>
);
```

### Read only and required

```tsx
const ReadOnlyAndRequired = () => (
  <NumberField defaultValue={1} aria-label="Count" isReadOnly isRequired>
    <Group>
      <Button slot="decrement" />
      <Input />
      <Button slot="increment" />
    </Group>
  </NumberField>
);
```

### Small

```tsx
const SmallExample = () => (
  <NumberField defaultValue={1} aria-label="Count">
    <Group size="sm">
      <Button slot="decrement" />
      <Input />
      <Button slot="increment" />
    </Group>
  </NumberField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `number` |  | The controlled number. |
| `defaultValue` | `number` |  | The initial number when uncontrolled. |
| `onChange` | `(value: number) => void` |  | Called with the committed number, or NaN when the field is emptied. |
| `minValue` | `number` |  | The smallest allowed number. |
| `maxValue` | `number` |  | The largest allowed number. |
| `step` | `number` | `1` | The amount the arrows add. |
| `formatOptions` | `Intl.NumberFormatOptions` |  | Currency, percent and digit options; they also decide which characters can be typed. |
| `locale` | `string` | `the I18nProvider locale` | The locale that parses and formats the text. |
| `commitBehavior` | `"snap" \| "validate"` | `"snap"` | Clamp and round on commit, or keep the value and report it invalid. |
| `isDisabled` | `boolean` | `false` | Disables the field. |
| `isReadOnly` | `boolean` | `false` | Shows the number but refuses edits. |
| `isRequired` | `boolean` | `false` | Marks the field required. |
| `isInvalid` | `boolean` | `false` | Marks the field invalid. |
| `validate` | `(value: number) => string \| string[] \| true \| null \| undefined` |  | Returns the error message for a number that is not acceptable. |
| `autoFocus` | `boolean` | `false` | Focuses the input on mount. |
| `aria-label` | `string` |  | Names the field when there is no Label. |
| `aria-labelledby` | `string` |  | Id of the element naming the field. |
| `aria-describedby` | `string` |  | Id of an element describing the field. |
| `slot` | `string \| null` |  | Names the slot of NumberFieldContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"flex-col"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, Group with Input and Buttons in the increment and decrement slots, description, FieldError. |
| `ref` | `Ref<DirectHandle>` |  | The field's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isFocusWithin` | `boolean` | A part of the field holds focus. |
| `isDisabled` | `boolean` | The field is disabled. |
| `isInvalid` | `boolean` | The value is invalid. |
| `isReadOnly` | `boolean` | The field is read only. |
| `isRequired` | `boolean` | The field is required. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-focus-within` | Present while a part of the field holds focus. |
| `data-disabled` | Present while disabled. |
| `data-invalid` | Present while invalid. |
| `data-readonly` | Present while read only. |
| `data-required` | Present while required. |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowUp / ArrowDown | Adds or subtracts one step. |
| PageUp / PageDown | Adds or subtracts ten steps. |
| Home / End | Jumps to the minimum or maximum, when set. |
| Enter | Commits the typed text. |

## Accessibility

- Role: spinbutton
- Accessible name: Label, aria-label or aria-labelledby
- States: disabled
- The value is the text shown, formatted for the locale.
- The Buttons in the increment and decrement slots are named Increase and Decrease and stay out of the Tab order.
